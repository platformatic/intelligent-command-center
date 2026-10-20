'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

// Holds the reads of the keys containing the marker until released, to order them after other events
function holdReads (t, marker) {
  const { promise: started, resolve: onStarted } = Promise.withResolvers()
  const { promise: released, resolve: release } = Promise.withResolvers()

  const pttl = Redis.prototype.pttl
  Redis.prototype.pttl = async function (key, ...args) {
    const result = await pttl.call(this, key, ...args)

    if (typeof key === 'string' && key.includes(marker)) {
      onStarted()
      await released
    }

    return result
  }
  t.after(() => { Redis.prototype.pttl = pttl })

  return { started, release }
}

async function listRoutes (cacheManager, applicationId) {
  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)
  return JSON.parse(body).server.map((entry) => entry.route)
}

test('should not list a nextjs entry deleted while its notification is processed', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  // Load the listing, so that the notifications update it
  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), [])

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const route = `/race-${randomUUID()}`
  const key = `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
  const entry = {
    applicationId: 'frontend',
    lastModified: Date.now(),
    revalidate: 60,
    value: { kind: 'APP_PAGE', headers: {}, html: '' }
  }

  // The entry is read after its creation, but that read completes only after its deletion
  const { started, release } = holdReads(t, Buffer.from(route).toString('base64url'))
  await redis.set(key, Buffer.from(pack(entry)).toString('base64url'), 'EX', 60)
  await started

  await redis.del(key)
  await sleep(200)
  release()
  await sleep(200)

  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), [])
})

test('should not list a nextjs entry deleted while the cache is scanned', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const route = `/race-${randomUUID()}`
  const key = `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
  const entry = {
    applicationId: 'frontend',
    lastModified: Date.now(),
    revalidate: 60,
    value: { kind: 'APP_PAGE', headers: {}, html: '' }
  }
  await redis.set(key, Buffer.from(pack(entry)).toString('base64url'), 'EX', 60)

  // The first listing scans the cache, and its read of the entry completes only after its deletion
  const { started, release } = holdReads(t, Buffer.from(route).toString('base64url'))
  const listing = listRoutes(cacheManager, applicationId)
  await started

  await redis.del(key)
  await sleep(200)
  release()

  assert.deepStrictEqual(await listing, [])
})
