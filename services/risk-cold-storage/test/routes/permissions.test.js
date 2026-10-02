'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { bootstrap } = require('../helper')

const appId = randomUUID()
const superAdmin = { id: 'u0', role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allAdmin = { id: 'u1', role: 'user', grants: { all: 'admin', apps: {} } }
const allViewer = { id: 'u2', role: 'user', grants: { all: 'viewer', apps: {} } }
const appAdmin = { id: 'u3', role: 'user', grants: { all: null, apps: { [appId]: 'admin' } } }
const none = { id: 'u4', role: 'user', grants: { all: null, apps: {} } }

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

test('window reads need read access on every application', async (t) => {
  const app = await bootstrap(t)

  for (const url of ['/paths/window', '/db/window', '/latencies/window']) {
    for (const user of [allViewer, superAdmin]) {
      const res = await app.inject({ method: 'GET', url, headers: asUser(user) })
      assert.strictEqual(res.statusCode, 200, `${url} ${user.id}`)
    }
    for (const user of [appAdmin, none]) {
      const res = await app.inject({ method: 'GET', url, headers: asUser(user) })
      assert.strictEqual(res.statusCode, 403, `${url} ${user.id}`)
      assert.strictEqual(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
    }
    const internal = await app.inject({ method: 'GET', url })
    assert.strictEqual(internal.statusCode, 200, url)
  }
})

test('GET /download/:file needs read access on every application', async (t) => {
  const app = await bootstrap(t)

  for (const user of [appAdmin, none]) {
    const res = await app.inject({ method: 'GET', url: '/download/missing.zip', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
  }

  const res = await app.inject({ method: 'GET', url: '/download/missing.zip', headers: asUser(allViewer) })
  assert.strictEqual(res.statusCode, 404)
})

test('dumps and sync are system writes for users and unchanged internally', async (t) => {
  const app = await bootstrap(t)
  const writes = [
    { method: 'POST', url: '/paths/dump', payload: { dump: [] } },
    { method: 'POST', url: '/db/dump', payload: { dump: [] } },
    { method: 'POST', url: '/latencies/dump', payload: { dump: [] } },
    { method: 'GET', url: '/sync' }
  ]

  for (const req of writes) {
    for (const user of [allAdmin, appAdmin]) {
      const res = await app.inject({ ...req, headers: asUser(user) })
      assert.strictEqual(res.statusCode, 403, `${req.url} ${user.id}`)
    }
    const admin = await app.inject({ ...req, headers: asUser(superAdmin) })
    assert.strictEqual(admin.statusCode, 200, req.url)
    const internal = await app.inject(req)
    assert.strictEqual(internal.statusCode, 200, req.url)
  }
})

test('sync status and history stay readable by every user', async (t) => {
  const app = await bootstrap(t)

  for (const url of ['/status', '/sync/config', '/importsExports']) {
    const res = await app.inject({ method: 'GET', url, headers: asUser(none) })
    assert.strictEqual(res.statusCode, 200, url)
  }
})

test('unused generated routes are disabled', async (t) => {
  const app = await bootstrap(t)
  const removed = [
    { method: 'GET', url: '/paths' },
    { method: 'POST', url: '/paths', payload: { path: 'x' } },
    { method: 'GET', url: '/calculations' },
    { method: 'POST', url: '/calculations', payload: {} },
    { method: 'GET', url: '/dbOperations' },
    { method: 'GET', url: '/latencies' },
    { method: 'POST', url: '/latencies', payload: {} },
    { method: 'POST', url: '/importsExports', payload: { success: true, isExport: true } },
    { method: 'PUT', url: '/importsExports', payload: {} },
    { method: 'PUT', url: `/importsExports/${randomUUID()}`, payload: {} },
    { method: 'DELETE', url: `/importsExports/${randomUUID()}` }
  ]

  for (const req of removed) {
    const res = await app.inject({ ...req, headers: asUser(superAdmin) })
    assert.strictEqual(res.statusCode, 404, `${req.method} ${req.url}`)
  }
})
