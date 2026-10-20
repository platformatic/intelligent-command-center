'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { startCacheManager, generateRequests } = require('./helper')

// A failed scan of the cached entries must not leave a partial listing behind
test('should scan the cache again after a failed scan', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  await generateRequests(t, keyPrefix, [{ method: 'GET', path: '/test-1' }])

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  // An incomplete msgpack value, which cannot be decoded
  const invalidKey = `${keyPrefix}:cache:next:frontend:values:${Buffer.from('/invalid').toString('base64url')}`
  await redis.set(invalidKey, Buffer.from([0xc4]).toString('base64url'))

  const listEntries = () => cacheManager.inject({ url: `/applications/${applicationId}/http-cache` })

  {
    const { statusCode } = await listEntries()
    assert.strictEqual(statusCode, 500)
  }

  // The failed scan is not reused
  {
    const { statusCode } = await listEntries()
    assert.strictEqual(statusCode, 500)
  }

  await redis.del(invalidKey)

  {
    const { statusCode, body } = await listEntries()
    assert.strictEqual(statusCode, 200, body)
    assert.ok(JSON.parse(body).client.find((entry) => entry.path === '/test-1'))
  }
})

test('should wait for the scan of the cache before listing the entries', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const requests = []
  for (let i = 0; i < 200; i++) {
    requests.push({ method: 'GET', path: `/test-${i}` })
  }
  await generateRequests(t, keyPrefix, requests)

  // The second request arrives while the first one is still scanning the cache
  const responses = await Promise.all([
    cacheManager.inject({ url: `/applications/${applicationId}/http-cache?limit=500` }),
    cacheManager.inject({ url: `/applications/${applicationId}/http-cache?limit=500` })
  ])

  for (const { statusCode, body } of responses) {
    assert.strictEqual(statusCode, 200, body)
    assert.strictEqual(JSON.parse(body).client.length, 200)
  }
})
