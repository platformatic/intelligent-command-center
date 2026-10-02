'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { startCacheManager, generateRequests } = require('./helper')

function personas (applicationId) {
  return {
    viewer: { id: 'u1', role: 'user', grants: { all: null, apps: { [applicationId]: 'viewer' } } },
    admin: { id: 'u2', role: 'user', grants: { all: null, apps: { [applicationId]: 'admin' } } },
    none: { id: 'u3', role: 'user', grants: { all: null, apps: {} } }
  }
}

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

test('cache reads need app:read and invalidation needs app:write', async (t) => {
  const applicationId = randomUUID()
  const { viewer, admin, none } = personas(applicationId)
  const cacheManager = await startCacheManager(t)

  await generateRequests(t, `${applicationId}:`, [{ method: 'GET', path: '/test-1' }])

  const listUrl = `/applications/${applicationId}/http-cache`

  let res = await cacheManager.inject({ url: listUrl, headers: asUser(viewer) })
  assert.strictEqual(res.statusCode, 200, res.body)
  const [entry] = res.json().client
  assert.ok(entry)

  res = await cacheManager.inject({ url: listUrl, headers: asUser(none) })
  assert.strictEqual(res.statusCode, 403)
  assert.strictEqual(res.json().code, 'PLT_ICC_PERMISSION_DENIED')

  const entryUrl = `/applications/${applicationId}/http-cache/${entry.id}?kind=HTTP_CACHE`
  res = await cacheManager.inject({ url: entryUrl, headers: asUser(viewer) })
  assert.strictEqual(res.statusCode, 200, res.body)
  res = await cacheManager.inject({ url: entryUrl, headers: asUser(none) })
  assert.strictEqual(res.statusCode, 403)

  const dependentsUrl = `/applications/${applicationId}/http-cache/${entry.id}/dependents`
  res = await cacheManager.inject({ url: dependentsUrl, headers: asUser(viewer) })
  assert.strictEqual(res.statusCode, 200, res.body)
  res = await cacheManager.inject({ url: dependentsUrl, headers: asUser(none) })
  assert.strictEqual(res.statusCode, 403)

  const invalidate = {
    method: 'POST',
    url: `/applications/${applicationId}/http-cache/invalidate`,
    body: { httpCacheIds: [entry.id] }
  }
  res = await cacheManager.inject({ ...invalidate, headers: asUser(viewer) })
  assert.strictEqual(res.statusCode, 403)
  res = await cacheManager.inject({ ...invalidate, headers: asUser(none) })
  assert.strictEqual(res.statusCode, 403)

  // Nothing was invalidated by the denied requests.
  res = await cacheManager.inject({ url: listUrl })
  assert.strictEqual(res.json().client.length, 1)

  res = await cacheManager.inject({ ...invalidate, headers: asUser(admin) })
  assert.strictEqual(res.statusCode, 200, res.body)

  // Internal callers without a user are not restricted.
  res = await cacheManager.inject(invalidate)
  assert.strictEqual(res.statusCode, 200, res.body)
})

test('dependents from applications the user cannot read are hidden', async (t) => {
  const applicationId1 = randomUUID()
  const applicationId2 = randomUUID()
  const { viewer } = personas(applicationId1)
  const cacheManager = await startCacheManager(t)

  await generateRequests(t, `${applicationId1}:`, [
    { method: 'GET', path: '/test-1', cacheTags: ['tag1'] },
    { method: 'GET', path: '/test-2', cacheTags: ['tag1'] }
  ])
  await generateRequests(t, `${applicationId2}:`, [
    { method: 'GET', path: '/test-3', cacheTags: ['tag1'] }
  ])

  const res = await cacheManager.inject({ url: `/applications/${applicationId1}/http-cache` })
  const entry = res.json().client.find((e) => e.path === '/test-1')
  const dependentsUrl = `/applications/${applicationId1}/http-cache/${entry.id}/dependents`

  const internal = await cacheManager.inject({ url: dependentsUrl })
  assert.strictEqual(internal.statusCode, 200, internal.body)
  const allApps = new Set()
  for (const dependent of internal.json().dependents) allApps.add(dependent.applicationId)
  assert.ok(allApps.has(applicationId2))

  const scoped = await cacheManager.inject({ url: dependentsUrl, headers: asUser(viewer) })
  assert.strictEqual(scoped.statusCode, 200, scoped.body)
  const { dependents } = scoped.json()
  assert.ok(dependents.length > 0)
  for (const dependent of dependents) {
    assert.strictEqual(dependent.applicationId, applicationId1)
  }
})
