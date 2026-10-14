'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID, createHash } = require('node:crypto')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

// Next >= 16.4 stores pages under /route-cache/<kind>/<sha256>/$<path>
test('should list the page route of a Next 16.4 route-cache key', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const hash = createHash('sha256').update('/products/[id]').digest('hex')
  const route = `/route-cache/app/${hash}/$/products/1`
  const keyPrefix = `${applicationId}:`
  const key = `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
  const entry = {
    lastModified: Date.now(),
    revalidate: 60,
    value: { kind: 'APP_PAGE', headers: { 'content-type': 'text/html' } }
  }
  await redis.set(key, Buffer.from(pack(entry)).toString('base64url'))

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  const { server } = JSON.parse(body)
  assert.strictEqual(server.length, 1)
  assert.strictEqual(server[0].kind, 'NEXT_CACHE_PAGE')
  assert.strictEqual(server[0].route, '/products/1')
})
