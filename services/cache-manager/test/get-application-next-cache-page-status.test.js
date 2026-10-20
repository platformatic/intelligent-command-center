'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

test('should get the status of the nextjs pages', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const pages = { '/missing': 404, '/found': undefined }
  for (const [route, status] of Object.entries(pages)) {
    const entry = {
      applicationId: 'frontend',
      lastModified: Date.now(),
      revalidate: 60,
      value: { kind: 'APP_PAGE', headers: {}, html: '', status }
    }
    const key = `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
    await redis.set(key, Buffer.from(pack(entry)).toString('base64url'), 'EX', 60)
  }

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  const statuses = Object.fromEntries(JSON.parse(body).server.map((entry) => [entry.route, entry.statusCode]))

  // Next.js serves the pages without a status as 200
  assert.deepStrictEqual(statuses, { '/missing': 404, '/found': 200 })
})
