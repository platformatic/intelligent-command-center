'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

test('should keep the multiple values of the headers', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const headers = { 'set-cookie': ['a=1', 'b=2'], 'content-type': 'application/json' }
  const entry = {
    applicationId: 'frontend',
    lastModified: Date.now(),
    revalidate: 60,
    value: {
      kind: 'FETCH',
      data: { url: 'http://backend.plt.local/cookies', headers, body: '', status: 200 }
    }
  }
  const key = `${keyPrefix}:cache:next:frontend:values:${Buffer.from('fetch-cookies').toString('base64url')}`
  await redis.set(key, Buffer.from(pack(entry)).toString('base64url'), 'EX', 60)

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  const fetchEntry = JSON.parse(body).client.find((entry) => entry.path === '/cookies')
  assert.deepStrictEqual(fetchEntry.headers, headers)
})
