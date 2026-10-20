'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { request } = require('undici')
const { startCacheManager, startNextCacheApp } = require('./helper')

// The tag sets are next to the values, under the same application and build prefixes
function getTagsKey (valueKey, tag) {
  return valueKey.replace(/:values:[^:]+$/, `:tags:${Buffer.from(tag).toString('base64url')}`)
}

test('should remove the invalidated nextjs entries from their tags', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  // The fetch tagged as first, second and third by the fixture
  const entry = JSON.parse(body).client.find((entry) => entry.path === '/time')
  const key = `${keyPrefix}:cache:next:${Buffer.from(entry.id, 'base64url').toString()}`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const tags = ['first', 'second', 'third']
  for (const tag of tags) {
    assert.strictEqual(await redis.sismember(getTagsKey(key, tag), key), 1, tag)
  }

  {
    const { statusCode, body } = await cacheManager.inject({
      method: 'POST',
      url: `/applications/${applicationId}/http-cache/invalidate`,
      body: { nextCacheIds: [entry.id] }
    })
    assert.strictEqual(statusCode, 200, body)
  }

  assert.strictEqual(await redis.exists(key), 0)
  for (const tag of tags) {
    assert.strictEqual(await redis.sismember(getTagsKey(key, tag), key), 0, tag)
  }
})

test('should delete an invalidated nextjs entry that cannot be decoded', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  // An incomplete msgpack value, which cannot be decoded
  const nextKey = `frontend:values:${Buffer.from('/invalid').toString('base64url')}`
  const key = `${keyPrefix}:cache:next:${nextKey}`
  await redis.set(key, Buffer.from([0xc4]).toString('base64url'))

  const { statusCode, body } = await cacheManager.inject({
    method: 'POST',
    url: `/applications/${applicationId}/http-cache/invalidate`,
    body: { nextCacheIds: [Buffer.from(nextKey).toString('base64url')] }
  })

  // The error is reported, but the value is gone
  assert.strictEqual(statusCode, 500, body)
  assert.strictEqual(await redis.exists(key), 0)
})
