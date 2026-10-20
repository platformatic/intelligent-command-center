'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

// Next.js allows pages without headers
function pageWithoutHeaders () {
  return Buffer.from(pack({
    applicationId: 'frontend',
    lastModified: Date.now(),
    revalidate: 60,
    value: { kind: 'APP_PAGE', html: '' }
  })).toString('base64url')
}

function pageKey (keyPrefix, route) {
  return `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
}

async function listRoutes (cacheManager, applicationId) {
  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)
  return JSON.parse(body).server.map((entry) => entry.route).sort()
}

test('should list the nextjs pages without headers', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  // Found by the initial scan
  await redis.set(pageKey(keyPrefix, '/scanned'), pageWithoutHeaders(), 'EX', 60)
  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), ['/scanned'])

  // Added by the notifications
  await redis.set(pageKey(keyPrefix, '/notified'), pageWithoutHeaders(), 'EX', 60)
  await sleep(500)
  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), ['/notified', '/scanned'])
})
