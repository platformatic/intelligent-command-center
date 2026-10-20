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

  #cacheHandler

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
        const promise = this.#redis.get(nextCacheKey)
          .then((entry) => {
            if (!entry) return
            const cacheEntry = this.#convertToCacheEntry(nextCacheKey, entry)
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
        '__keyevent@0__:del',
        '__keyevent@0__:expired'
      )
    } catch (err) {
      this.subscribed = false
      if (this.#redisSubscribe) {
        await this.#redisSubscribe.quit()
      }

      throw err
    }

    this.#redisSubscribe.on('message', async (channel, key) => {
      try {
        const regexp = /:cache:next:(.*):values:(.*)/
        if (!regexp.test(key)) return

        const keyPrefix = key.split(':cache:next:', 2)[0]
        const id = this.#generateEntryId(key)

        // A new cache entry was added
        if (channel === '__keyevent@0__:set') {
          const entry = await this.#redis.get(key)
          if (!entry) return

          const cacheEntry = this.#convertToCacheEntry(key, entry)
          if (!cacheEntry) return
          this.emit('add-entry', { ...cacheEntry, keyPrefix })
          return
        }

        // A cache entry was deleted
        if (
          channel === '__keyevent@0__:del' ||
          channel === '__keyevent@0__:expired'
        ) {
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

    if (kind === 'NEXT_CACHE_FETCH') {
      value = this.#deserializeNextCacheValue(value)
      return this.#parseNextCacheResponse(value.value.data.body)
    }

    if (kind === 'NEXT_CACHE_PAGE') {
      value = this.#deserializeNextCacheValue(value)
      return value.value.html
    }

    if (kind === 'NEXT_CACHE_COMPONENT') {
      value = this.#deserializeNextCacheValue(value)
      return Buffer.from(value.value).toString()
    }

    throw errors.InvalidCacheKind(kind)
  }

  async deleteIds (ids, keyPrefix) {
    const promises = []
    const isrKeys = []

    for (const id of ids) {
      const key = this.#deserializeNextCacheKey(id, keyPrefix)

      if (key.includes(':components:values:')) {
        promises.push(this.#deleteComponent(key))
      } else {
        isrKeys.push(key)
      }
    }

    if (isrKeys.length > 0) {
      const cacheHandler = await this.#getCacheHandler()
      for (const key of isrKeys) {
        promises.push(cacheHandler.remove(key, true))
      }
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

  async #getCacheHandler () {
    if (!this.#cacheHandler) {
      // v2 exposed `cachingValkey` directly on the package; v3 exposes
      // a path lookup via getCacheHandlerPath('valkey-isr') and expects
      // the consumer to dynamic-import that path.
      const next = await import('@platformatic/next')
      const cachingPath = next.getCacheHandlerPath('valkey-isr')
      const { CacheHandler } = await import(cachingPath)
      this.#cacheHandler = new CacheHandler({
        standalone: true,
        logger: this.#logger,
        store: this.#redis
      })
    }
    return this.#cacheHandler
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

  #convertToCacheEntry (key, entry) {
    const parsedEntry = this.#deserializeNextCacheValue(entry)

    // "use cache" entries hold the raw RSC payload, without a kind
    if (key.includes(':components:values:')) {
      return this.#convertComponentToCacheEntry({ key, entry: parsedEntry })
    }

    const kind = parsedEntry.value.kind

    if (kind === 'FETCH') {
      return this.#convertFetchToCacheEntry({ key, entry: parsedEntry })
    }

    if (kind === 'PAGE' || kind === 'APP_PAGE') {
      return this.#convertPageToCacheEntry({ key, entry: parsedEntry })
    }

    // Next also caches route handlers (APP_ROUTE), redirects and images. They
    // are not shown, and one unknown kind must not stop the listing or the
    // event stream for every other entry.
    return null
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
      statusCode: 200,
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
  async #deleteComponent (key) {
    const value = await this.#redis.get(key)
    if (!value) return

    const { tags } = this.#deserializeNextCacheValue(value)
    const section = key.slice(0, key.lastIndexOf(':values:'))

    const promises = [this.#redis.del(key)]
    for (const tag of tags ?? []) {
      const tagsKey = `${section}:tags:${Buffer.from(tag).toString('base64url')}`
      promises.push(this.#redis.srem(tagsKey, key))
    }

    await Promise.all(promises)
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
    const parts = JSON.parse(nextKey)
    const index = parts.indexOf(functionId)

    if (index !== -1 && Array.isArray(parts[index + 1])) {
      args = JSON.stringify(parts[index + 1])
    }
  } catch {
    // Keys with root params or non-JSON arguments are not plain JSON
  }

  return args
}

module.exports = { NextCacheManager }
