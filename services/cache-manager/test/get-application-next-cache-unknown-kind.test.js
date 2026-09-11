'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { request } = require('undici')
const {
  startCacheManager,
  startNextCacheApp
} = require('./helper')

// Next also caches route handlers as APP_ROUTE entries. cache-manager does not
// display them, and one of them must not fail the listing of every other entry
// (nor, before this, take the worker down with an unhandled rejection).
test('should list the nextjs cache when it holds entries of an unknown kind', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const routeKey = `${keyPrefix}:cache:next:frontend:values:/api/time`
  const routeEntry = {
    lastModified: Date.now(),
    revalidate: 60,
    value: {
      kind: 'APP_ROUTE',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"time":1}')
    }
  }
  await redis.set(routeKey, Buffer.from(pack(routeEntry)).toString('base64url'))

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.deepStrictEqual(statusCode, 200, body)

  const { client, server } = JSON.parse(body)
  assert.ok(client.find((entry) => entry.path === '/time'), 'fetch entries are still listed')
  assert.strictEqual(server.length, 1, 'page entries are still listed')
  assert.strictEqual(server[0].kind, 'NEXT_CACHE_PAGE')
  assert.ok(!server.find((entry) => entry.route === '/api/time'), 'route handler entries are not listed')
})
