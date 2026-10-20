'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

test('should reject a kind different from the one of the nextjs entry', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const values = {
    page: { kind: 'APP_PAGE', headers: {}, html: '<p>page</p>' },
    fetch: { kind: 'FETCH', data: { url: 'http://backend.plt.local/data', headers: {}, body: '', status: 200 } }
  }

  const ids = {}
  for (const [name, value] of Object.entries(values)) {
    const nextKey = `frontend:values:${Buffer.from(name).toString('base64url')}`
    const entry = { applicationId: 'frontend', lastModified: Date.now(), revalidate: 60, value }
    await redis.set(`${keyPrefix}:cache:next:${nextKey}`, Buffer.from(pack(entry)).toString('base64url'), 'EX', 60)
    ids[name] = Buffer.from(nextKey).toString('base64url')
  }

  const getEntry = (id, kind) => cacheManager.inject({
    url: `/applications/${applicationId}/http-cache/${id}?kind=${kind}`
  })

  {
    const { statusCode, body } = await getEntry(ids.page, 'NEXT_CACHE_PAGE')
    assert.strictEqual(statusCode, 200, body)
    assert.strictEqual(body, '<p>page</p>')
  }

  for (const [id, kind] of [
    [ids.page, 'NEXT_CACHE_FETCH'],
    [ids.page, 'NEXT_CACHE_COMPONENT'],
    [ids.fetch, 'NEXT_CACHE_PAGE']
  ]) {
    const { statusCode, body } = await getEntry(id, kind)
    assert.strictEqual(statusCode, 400, `${kind}: ${body}`)
    assert.strictEqual(JSON.parse(body).code, 'PLT_CACHE_MANAGER_INVALID_CACHE_KIND')
  }
})
