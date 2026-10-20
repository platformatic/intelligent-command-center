'use strict'

const fp = require('fastify-plugin')
const orama = require('@orama/orama')
const { RedisCacheManager } = require('undici-cache-redis')
const { NextCacheManager } = require('../lib/next-cache-manager')
const errors = require('./errors')

module.exports = fp(async function (app) {
  const isCacheEnabled = app.env.PLT_FEATURE_CACHE
  const connectionString = app.env.PLT_APPLICATIONS_VALKEY_CONNECTION_STRING

  if (!isCacheEnabled) return

  // The cache routes need the cache connection
  if (!connectionString) {
    throw new errors.MissingValkeyConnectionString()
  }

  const valkeyUrl = new URL(connectionString)

  const oramaDBs = new Map()

  const redisClientOptions = {
    host: valkeyUrl.hostname,
    port: valkeyUrl.port,
    password: valkeyUrl.password,
    username: valkeyUrl.username
  }
  if (valkeyUrl.protocol === 'rediss:') {
    redisClientOptions.tls = {}
  }

  const nextCacheManager = new NextCacheManager({
    configureKeyspaceEvents: app.env.PLT_CACHE_MANAGER_CONFIGURE_KEYSPACE_EVENT_NOTIFY,
    logger: app.log,
    clientOpts: redisClientOptions
  })

  nextCacheManager.on('add-entry', (entry) => {
    const appOramaDBs = oramaDBs.get(entry.keyPrefix)?.deref()
    if (!appOramaDBs) return

    if (entry.kind === 'FETCH') {
      orama.update(appOramaDBs.client, entry.id, {
        kind: 'NEXT_CACHE_FETCH',
        id: entry.id,
        origin: entry.origin,
        path: entry.path,
        method: entry.method,
        headers: stringifyOramaHeaders(entry.headers),
        statusCode: entry.statusCode,
        cachedAt: entry.cachedAt,
        deleteAt: entry.deleteAt
      })
      return
    }

    if (entry.kind === 'COMPONENT') {
      orama.update(appOramaDBs.server, entry.id, {
        kind: 'NEXT_CACHE_COMPONENT',
        id: entry.id,
        serviceId: entry.serviceId,
        file: entry.file,
        args: entry.args,
        tags: entry.tags,
        cachedAt: entry.cachedAt,
        deleteAt: entry.deleteAt
      })
      return
    }

    if (entry.kind === 'PAGE' || entry.kind === 'APP_PAGE') {
      orama.update(appOramaDBs.server, entry.id, {
        kind: 'NEXT_CACHE_PAGE',
        id: entry.id,
        serviceId: entry.serviceId,
        route: entry.route,
        headers: stringifyOramaHeaders(entry.headers),
        statusCode: entry.statusCode,
        cachedAt: entry.cachedAt,
        deleteAt: entry.deleteAt
      })
    }
  })

  nextCacheManager.on('delete-entry', (entry) => {
    const appOramaDBs = oramaDBs.get(entry.keyPrefix)?.deref()
    if (!appOramaDBs) return
    orama.remove(appOramaDBs.client, entry.id)
    orama.remove(appOramaDBs.server, entry.id)
  })

  nextCacheManager.on('error', (error) => {
    app.log.error('Error in the NextCacheManager', error)
  })

  // The listings missed the changes made while disconnected: they are rebuilt on the next request.
  // The HTTP cache uses the same Valkey, so it is disconnected at the same time.
  nextCacheManager.on('reconnect', () => {
    app.log.warn('Reconnected to the cache notifications, rebuilding the cache listings')
    oramaDBs.clear()
  })

  await nextCacheManager.subscribe()

  const httpCacheManager = new RedisCacheManager({
    clientConfigKeyspaceEventNotify: app.env.PLT_CACHE_MANAGER_CONFIGURE_KEYSPACE_EVENT_NOTIFY,
    clientOpts: redisClientOptions
  })

  httpCacheManager.on('add-entry', (entry) => {
    const appOramaDBs = oramaDBs.get(entry.keyPrefix)?.deref()
    if (!appOramaDBs) return

    orama.insert(appOramaDBs.client, {
      kind: 'HTTP_CACHE',
      id: entry.id,
      origin: entry.origin,
      path: entry.path,
      method: entry.method,
      statusCode: entry.statusCode,
      cachedAt: entry.cachedAt,
      deleteAt: entry.deleteAt,
      headers: stringifyOramaHeaders(entry.headers)
    })
  })

  httpCacheManager.on('delete-entry', (entry) => {
    const appOramaDBs = oramaDBs.get(entry.keyPrefix)?.deref()
    if (!appOramaDBs) return
    orama.remove(appOramaDBs.client, entry.id)
  })

  httpCacheManager.on('error', (error) => {
    app.log.error('Error in the RedisCacheManager', error)
  })

  await httpCacheManager.subscribe()

  app.decorate('getCacheEntries', async (applicationId, { search, limit, offset }) => {
    const keyPrefix = serializeKeyPrefix(applicationId)

    const { client: clientDB, server: serverDB } = await getOramaCache(keyPrefix)
    const clientResults = orama.search(clientDB, { term: search, limit, offset })
    const serverResults = orama.search(serverDB, { term: search, limit, offset })

    const foundClientEntries = []
    const foundServerEntries = []

    for (const oramaHit of clientResults.hits) {
      const { headers, ...entry } = oramaHit.document
      if (headers) {
        entry.headers = parseOramaHeaders(headers)
      }
      foundClientEntries.push(entry)
    }

    for (const oramaHit of serverResults.hits) {
      const { headers, ...entry } = oramaHit.document
      if (headers) {
        entry.headers = parseOramaHeaders(headers)
      }
      foundServerEntries.push(entry)
    }

    return { client: foundClientEntries, server: foundServerEntries }
  })

  app.decorate('getCacheEntryValue', async (applicationId, kind, entryId) => {
    const keyPrefix = serializeKeyPrefix(applicationId)

    let value = null

    if (kind === 'HTTP_CACHE') {
      value = await httpCacheManager.getResponseById(entryId, keyPrefix)
    } else if (
      kind === 'NEXT_CACHE_FETCH' ||
      kind === 'NEXT_CACHE_PAGE' ||
      kind === 'NEXT_CACHE_COMPONENT'
    ) {
      value = await nextCacheManager.getResponseById(entryId, kind, keyPrefix)
    } else {
      throw errors.InvalidCacheKind(kind)
    }

    if (value === null || value === undefined) {
      throw errors.CacheEntryNotFound(entryId)
    }

    return value
  })

  app.decorate('getDependentEntries', async (applicationId, entryId) => {
    const keyPrefix = serializeKeyPrefix(applicationId)
    const dependentEntries = await httpCacheManager.getDependentEntries(entryId, keyPrefix)

    const result = []
    for (const entry of dependentEntries) {
      const { applicationId } = parseKeyPrefix(entry.keyPrefix)

      result.push({
        applicationId,
        id: entry.id,
        kind: 'HTTP_CACHE',
        origin: entry.origin,
        path: entry.path,
        method: entry.method,
        headers: entry.headers,
        cacheTags: entry.cacheTags,
        statusCode: entry.statusCode,
        cachedAt: entry.cachedAt,
        deleteAt: entry.deleteAt
      })
    }

    return result
  })

  app.decorate('invalidateCache', async (applicationId, { httpCacheIds, nextCacheIds }) => {
    const keyPrefix = serializeKeyPrefix(applicationId)
    const promises = []

    if (httpCacheIds.length > 0) {
      promises.push(httpCacheManager.deleteIds(httpCacheIds, keyPrefix))
    }

    if (nextCacheIds.length > 0) {
      promises.push(nextCacheManager.deleteIds(nextCacheIds, keyPrefix))
    }

    await Promise.all(promises)
  })

  function serializeKeyPrefix (applicationId) {
    return `${applicationId}:`
  }

  function parseKeyPrefix (keyPrefix) {
    const [applicationId] = keyPrefix.split(':')
    return { applicationId }
  }

  async function getOramaCache (keyPrefix) {
    let appOramaDBs = oramaDBs.get(keyPrefix)?.deref()
    if (appOramaDBs !== undefined) {
      // Another request may still be scanning the entries
      await appOramaDBs.ready
      return appOramaDBs
    }

    const clientOramaDB = orama.create({
      schema: {
        kind: 'string',
        id: 'string',
        origin: 'string',
        path: 'string',
        method: 'string',
        headers: 'string[]',
        statusCode: 'number',
        cachedAt: 'number',
        deleteAt: 'number'
      }
    })

    const serverOramaDB = orama.create({
      schema: {
        kind: 'string',
        id: 'string',
        headers: 'string[]',
        route: 'string',
        serviceId: 'string',
        file: 'string',
        args: 'string',
        tags: 'string[]'
      }
    })

    appOramaDBs = { client: clientOramaDB, server: serverOramaDB, ready: null }

    // This timeout is to prevent the WeakRef from being garbage collected
    // eslint-disable-next-line no-unused-vars
    let gcableAppOramaDBs = appOramaDBs
    setTimeout(() => { gcableAppOramaDBs = null }, 30000).unref()

    // Registered before the scan, so that the entries changed meanwhile update it too
    oramaDBs.set(keyPrefix, new WeakRef(appOramaDBs))
    appOramaDBs.ready = scanEntries(keyPrefix, clientOramaDB, serverOramaDB)

    try {
      await appOramaDBs.ready
    } catch (err) {
      // The next request scans the entries again
      if (oramaDBs.get(keyPrefix)?.deref() === appOramaDBs) {
        oramaDBs.delete(keyPrefix)
      }
      throw err
    }

    return appOramaDBs
  }

  async function scanEntries (keyPrefix, clientOramaDB, serverOramaDB) {
    await httpCacheManager.streamEntries(cacheEntry => {
      orama.update(clientOramaDB, cacheEntry.id, {
        kind: 'HTTP_CACHE',
        id: cacheEntry.id,
        origin: cacheEntry.origin,
        path: cacheEntry.path,
        method: cacheEntry.method,
        statusCode: cacheEntry.statusCode,
        cachedAt: cacheEntry.cachedAt,
        deleteAt: cacheEntry.deleteAt,
        headers: stringifyOramaHeaders(cacheEntry.headers)
      })
    }, keyPrefix)

    await nextCacheManager.streamEntries(cacheEntry => {
      if (cacheEntry.kind === 'FETCH') {
        orama.update(clientOramaDB, cacheEntry.id, {
          kind: 'NEXT_CACHE_FETCH',
          id: cacheEntry.id,
          origin: cacheEntry.origin,
          path: cacheEntry.path,
          method: cacheEntry.method,
          headers: stringifyOramaHeaders(cacheEntry.headers),
          statusCode: cacheEntry.statusCode,
          cachedAt: cacheEntry.cachedAt,
          deleteAt: cacheEntry.deleteAt
        })
        return
      }

      if (cacheEntry.kind === 'COMPONENT') {
        orama.update(serverOramaDB, cacheEntry.id, {
          kind: 'NEXT_CACHE_COMPONENT',
          id: cacheEntry.id,
          serviceId: cacheEntry.serviceId,
          file: cacheEntry.file,
          args: cacheEntry.args,
          tags: cacheEntry.tags,
          cachedAt: cacheEntry.cachedAt,
          deleteAt: cacheEntry.deleteAt
        })
        return
      }

      if (cacheEntry.kind === 'PAGE' || cacheEntry.kind === 'APP_PAGE') {
        orama.update(serverOramaDB, cacheEntry.id, {
          kind: 'NEXT_CACHE_PAGE',
          id: cacheEntry.id,
          serviceId: cacheEntry.serviceId,
          route: cacheEntry.route,
          headers: stringifyOramaHeaders(cacheEntry.headers),
          statusCode: cacheEntry.statusCode,
          cachedAt: cacheEntry.cachedAt,
          deleteAt: cacheEntry.deleteAt
        })
      }
    }, keyPrefix)
  }

  function stringifyOramaHeaders (headers) {
    const serializedHeaders = []
    // Next.js pages can have no headers
    for (const [key, value] of Object.entries(headers ?? {})) {
      // A header with multiple values, like set-cookie, is stored once per value
      for (const item of Array.isArray(value) ? value : [value]) {
        serializedHeaders.push(`${key}:${item}`)
      }
    }
    return serializedHeaders
  }

  function parseOramaHeaders (headers) {
    const parsedHeaders = {}
    for (const header of headers) {
      const separator = header.indexOf(':')
      const key = header.slice(0, separator)
      const value = header.slice(separator + 1)

      if (!Object.hasOwn(parsedHeaders, key)) {
        parsedHeaders[key] = value
      } else if (Array.isArray(parsedHeaders[key])) {
        parsedHeaders[key].push(value)
      } else {
        parsedHeaders[key] = [parsedHeaders[key], value]
      }
    }
    return parsedHeaders
  }

  app.addHook('onClose', async () => {
    await Promise.all([
      httpCacheManager.close(),
      nextCacheManager.close()
    ])
  })
}, {
  dependencies: ['env']
})
