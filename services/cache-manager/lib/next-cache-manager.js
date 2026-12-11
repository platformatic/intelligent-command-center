'use strict'

const EventEmitter = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { unpack } = require('msgpackr')
const errors = require('../plugins/errors')

class NextCacheManager extends EventEmitter {
  #redisClientOpts
  #redisConfigureKeyspaceEvents
  #redis
  #logger
  #abortController

  #subscribed
  #redisSubscribe

  // The latest read of each key being read. A read superseded by a newer one, or by a deletion,
  // is discarded, otherwise it could add back an entry deleted meanwhile.
  #lastReadId = 0
  #pendingReads = new Map()

  #closed

  constructor (opts) {
    super()

    if (opts) {
      if (typeof opts !== 'object') {
        throw new TypeError('expected opts to be an object')
      }

      this.#redisClientOpts = opts.clientOpts ?? {}
      this.#redisConfigureKeyspaceEvents = opts.configureKeyspaceEvents
    }

    this.#logger = opts.logger

    this.#redis = new Redis({
      enableAutoPipelining: true,
      ...this.#redisClientOpts
    })

    this.#abortController = new AbortController()

    this.#subscribed = false
    this.#redisSubscribe = null

    this.#closed = false
  }

  async streamEntries (callback, keyPrefix) {
    const pattern = `${keyPrefix}:cache:next:*:values:*`

    await this.#scanByPattern(pattern, async (keys) => {
      const promises = new Array(keys.length)

      for (let i = 0; i < keys.length; i++) {
        const nextCacheKey = keys[i]
        const promise = this.#readLatestEntry(nextCacheKey)
          .then(([entry, ttl]) => {
            if (!entry) return
            const cacheEntry = this.#convertToCacheEntry(nextCacheKey, entry, ttl)
            if (cacheEntry) callback(cacheEntry)
          })

        promises[i] = promise
      }

      await Promise.all(promises)
    })
  }

  async subscribe () {
    if (this.#subscribed) return
    this.#subscribed = true

    try {
      if (this.#redisConfigureKeyspaceEvents) {
        await this.#redis.send_command('CONFIG', [
          'SET', 'notify-keyspace-events', 'AKE'
        ])
      }

      this.#redisSubscribe = new Redis(this.#redisClientOpts)

      await this.#redisSubscribe.subscribe(
        '__keyevent@0__:set',
        '__keyevent@0__:expire',
        '__keyevent@0__:del',
        '__keyevent@0__:expired'
      )
    } catch (err) {
      this.#subscribed = false
      if (this.#redisSubscribe) {
        await this.#redisSubscribe.quit()
      }

      throw err
    }

    // The notifications sent while disconnected are lost, so what was read before may be outdated
    this.#redisSubscribe.on('ready', () => {
      this.emit('reconnect')
    })

    this.#redisSubscribe.on('message', async (channel, key) => {
      try {
        const regexp = /:cache:next:(.*):values:(.*)/
        if (!regexp.test(key)) return

        const keyPrefix = key.split(':cache:next:', 2)[0]
        const id = this.#generateEntryId(key)

        // A new cache entry was added, or its deletion time changed
        if (channel === '__keyevent@0__:set' || channel === '__keyevent@0__:expire') {
          const [entry, ttl] = await this.#readLatestEntry(key)
          if (!entry) return

          const cacheEntry = this.#convertToCacheEntry(key, entry, ttl)
          if (!cacheEntry) return
          this.emit('add-entry', { ...cacheEntry, keyPrefix })
          return
        }

        // A cache entry was deleted
        if (
          channel === '__keyevent@0__:del' ||
          channel === '__keyevent@0__:expired'
        ) {
          this.#pendingReads.delete(key)
          this.emit('delete-entry', { id, keyPrefix })
        }
      } catch (err) {
        this.emit('error', err)
      }
    })
  }

  async getResponseById (id, kind, keyPrefix) {
    const key = this.#deserializeNextCacheKey(id, keyPrefix)

    let value = await this.#redis.get(key)
    if (!value) {
      throw errors.CacheEntryNotFound(id)
    }

    value = this.#deserializeNextCacheValue(value)

    // Each kind holds its body in a different field, so the requested kind must be the stored one
    if (kind !== this.#getStoredKind(key, value)) {
      throw errors.InvalidCacheKind(kind)
    }

    if (kind === 'NEXT_CACHE_FETCH') {
      return this.#parseNextCacheResponse(value.value.data.body)
    }

    if (kind === 'NEXT_CACHE_PAGE') {
      return value.value.html
    }

    return Buffer.from(value.value).toString()
  }

  async deleteIds (ids, keyPrefix) {
    const promises = []
    for (const id of ids) {
      promises.push(this.#deleteEntry(this.#deserializeNextCacheKey(id, keyPrefix)))
    }

    await Promise.all(promises)
  }

  async close () {
    if (this.#closed) return
    this.#closed = true
    this.#abortController.abort()

    // Wait for scan operations abortions
    await sleep(100)

    const promises = [this.#redis.quit()]
    if (this.#subscribed) {
      promises.push(this.#redisSubscribe.quit())
    }
    await Promise.all(promises)
  }

  #scanByPattern (pattern, callback) {
    const stream = this.#redis.scanStream({ match: pattern })
    const promises = []

    const abortListener = () => { stream.close() }
    this.#abortController.signal.addEventListener('abort', abortListener)

    // A batch that fails before the stream ends would reject a promise nobody
    // is awaiting yet, and an unhandled rejection takes the whole worker down.
    // Record the first failure and report it once the scan is over.
    let firstError = null
    return new Promise((resolve, reject) => {
      stream.on('data', (keys) => {
        promises.push(callback(keys).catch((err) => { firstError ??= err }))
      })
      stream.on('end', () => Promise.all(promises).then(() => {
        if (firstError) reject(firstError)
        else resolve()
      }))

      stream.on('error', reject)
      stream.on('close', () => {
        this.#abortController.signal.removeEventListener('abort', abortListener)
      })
    })
  }

  // The entry and its remaining time to live in milliseconds
  #readEntry (key) {
    return Promise.all([this.#redis.get(key), this.#redis.pttl(key)])
  }

  // Like #readEntry, but an empty result when a newer read or a deletion of the key happened meanwhile
  async #readLatestEntry (key) {
    const readId = ++this.#lastReadId
    this.#pendingReads.set(key, readId)

    const result = await this.#readEntry(key)
    if (this.#pendingReads.get(key) !== readId) {
      return [null, null]
    }

    this.#pendingReads.delete(key)
    return result
  }

  #convertToCacheEntry (key, entry, ttl) {
    const parsedEntry = this.#deserializeNextCacheValue(entry)
    const kind = parsedEntry.value?.kind

    let cacheEntry
    // "use cache" entries hold the raw RSC payload, without a kind
    if (key.includes(':components:values:')) {
      cacheEntry = this.#convertComponentToCacheEntry({ key, entry: parsedEntry })
    } else if (kind === 'FETCH') {
      cacheEntry = this.#convertFetchToCacheEntry({ key, entry: parsedEntry })
    } else if (kind === 'PAGE' || kind === 'APP_PAGE') {
      cacheEntry = this.#convertPageToCacheEntry({ key, entry: parsedEntry })
    } else {
      // Next also caches route handlers (APP_ROUTE), redirects and images. They
      // are not shown, and one unknown kind must not stop the listing or the
      // event stream for every other entry.
      return null
    }

    // Valkey deletes the entry when its TTL ends. It depends on the @platformatic/next version
    // and can be extended after the entry is stored, so the computed time is only a fallback.
    if (ttl > 0) {
      cacheEntry.deleteAt = Date.now() + ttl
    }

    return cacheEntry
  }

  #convertFetchToCacheEntry (fetchEntry) {
    const { key, entry } = fetchEntry
    const { value, lastModified, revalidate } = entry
    const { kind, data } = value

    const url = new URL(data.url)
    return {
      kind,
      id: this.#generateEntryId(key),
      origin: url.origin,
      path: url.pathname + url.search + url.hash,
      method: 'GET',
      headers: data.headers,
      statusCode: data.status,
      cachedAt: lastModified,
      deleteAt: lastModified + revalidate * 1000
    }
  }

  #convertPageToCacheEntry (pageEntry) {
    const { key, entry } = pageEntry
    const { value, serviceId, applicationId, lastModified, revalidate } = entry
    const { kind } = value

    const encodedRoute = key.split(':').at(-1)
    let route = Buffer.from(encodedRoute, 'base64url').toString()
    // Next >= 16.4 keys pages as /route-cache/<kind>/<sha256 of source route>/$<path>
    const match = route.match(/^\/route-cache\/[^/]+\/[0-9a-f]{64}\/\$(\/.*)$/)
    if (match) route = match[1]

    return {
      kind,
      id: this.#generateEntryId(key),
      serviceId: serviceId ?? applicationId,
      route,
      headers: value.headers,
      // Next.js serves the pages without a status as 200
      statusCode: value.status ?? 200,
      cachedAt: lastModified,
      deleteAt: lastModified + revalidate * 1000
    }
  }

  #convertComponentToCacheEntry (componentEntry) {
    const { key, entry } = componentEntry
    const { meta, tags, timestamp, revalidate, expire, maxTTL } = entry

    const encodedKey = key.split(':').at(-1)
    const args = parseCacheFunctionArgs(Buffer.from(encodedKey, 'base64url').toString())

    // The cache handler drops the entry at the earliest of these
    const ttl = Math.min(...[revalidate, expire, maxTTL].filter(Number.isFinite))

    return {
      kind: 'COMPONENT',
      id: this.#generateEntryId(key),
      serviceId: meta?.applicationId,
      file: meta?.file,
      args,
      tags: tags ?? [],
      cachedAt: Math.round(timestamp),
      deleteAt: Math.round(timestamp + ttl * 1000)
    }
  }

  // Removes the value and its membership in the sets the cache handler keeps for each tag
  // Pages, fetches and "use cache" entries all store their tags in the value, and their tag sets
  // next to it, under the same application and build prefixes
  async #deleteEntry (key) {
    const value = await this.#redis.get(key)
    if (!value) return

    let tags
    try {
      tags = this.#deserializeNextCacheValue(value).tags
    } catch (err) {
      // Its tags are unknown, so its tag sets cannot be cleaned, but the value still must go
      this.#logger.error({ err, key }, 'Cannot decode the nextjs cache value, deleting it')
      await this.#redis.del(key)
      throw err
    }

    const section = key.slice(0, key.lastIndexOf(':values:'))

    const promises = [this.#redis.del(key)]
    for (const tag of tags ?? []) {
      const tagsKey = `${section}:tags:${Buffer.from(tag).toString('base64url')}`
      promises.push(this.#redis.srem(tagsKey, key))
    }

    await Promise.all(promises)
  }

  #getStoredKind (key, value) {
    // "use cache" entries hold the raw RSC payload, without a kind
    if (key.includes(':components:values:')) {
      return 'NEXT_CACHE_COMPONENT'
    }

    const kind = value.value?.kind
    if (kind === 'FETCH') {
      return 'NEXT_CACHE_FETCH'
    }

    if (kind === 'PAGE' || kind === 'APP_PAGE') {
      return 'NEXT_CACHE_PAGE'
    }
  }

  #deserializeNextCacheValue (data) {
    return unpack(Buffer.from(data, 'base64url'))
  }

  #deserializeNextCacheKey (data, keyPrefix) {
    const key = Buffer.from(data, 'base64url').toString()
    return `${keyPrefix}:cache:next:${key}`
  }

  #parseNextCacheResponse (body) {
    return Buffer.from(body, 'base64').toString()
  }

  #generateEntryId (key) {
    key = key.split(':cache:next:', 2).at(-1)
    return Buffer.from(key).toString('base64url')
  }
}

// The Next.js key is the React-encoded list of the function ID, its arguments and other parts.
// Their order depends on the Next.js version, but the arguments always follow the ID.
function parseCacheFunctionArgs (nextKey) {
  const functionId = nextKey.match(/"([0-9a-f]{42})"/)?.[1]

  let args
  try {
    const parts = JSON.parse(getLeadingList(nextKey))
    const index = parts.indexOf(functionId)

    if (index !== -1 && Array.isArray(parts[index + 1])) {
      args = JSON.stringify(parts[index + 1])
    }
  } catch {
    // Keys with non-JSON arguments do not start with a JSON list
  }

  return args
}

// Next.js can append the hash of the environment variables and the root params to the list
function getLeadingList (nextKey) {
  let depth = 0
  // The strings are matched whole to skip the brackets inside of them
  for (const { 0: token, index } of nextKey.matchAll(/"(?:\\.|[^"\\])*"|[[\]]/g)) {
    if (token === '[') depth++
    if (token === ']' && --depth === 0) return nextKey.slice(0, index + 1)
  }

  return nextKey
}

module.exports = { NextCacheManager }
