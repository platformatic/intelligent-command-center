'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const Fastify = require('fastify')
const { bootstrap } = require('../helper')

const appId = randomUUID()
const superAdmin = { id: 'u0', role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allViewer = { id: 'u1', role: 'user', grants: { all: 'viewer', apps: {} } }
const appAdmin = { id: 'u2', role: 'user', grants: { all: null, apps: { [appId]: 'admin' } } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

// risk-cold-storage in importer mode: /latencies reads only the window and
// /dump stops with a 503 before touching any store.
async function setup (t) {
  const coldStorage = Fastify()
  coldStorage.get('/status', async () => ({ isImporter: true, isExporter: false }))
  coldStorage.get('/latencies/window', async () => [])
  await coldStorage.listen({ port: 0, host: '127.0.0.1' })

  const previous = process.env.PLT_RISK_COLD_STORAGE_URL
  process.env.PLT_RISK_COLD_STORAGE_URL = `http://127.0.0.1:${coldStorage.server.address().port}`
  t.after(async () => {
    if (previous === undefined) delete process.env.PLT_RISK_COLD_STORAGE_URL
    else process.env.PLT_RISK_COLD_STORAGE_URL = previous
    await coldStorage.close()
  })

  return bootstrap(t)
}

test('GET /http-cache/:id/traces needs read access on every application', async (t) => {
  const server = await setup(t)
  const url = '/http-cache/some-cache-id/traces'

  for (const user of [allViewer, superAdmin]) {
    const res = await server.inject({ method: 'GET', url, headers: asUser(user) })
    assert.strictEqual(res.statusCode, 200, user.id)
  }

  for (const user of [appAdmin, none]) {
    const res = await server.inject({ method: 'GET', url, headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
    assert.strictEqual(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
  }

  const internal = await server.inject({ method: 'GET', url })
  assert.strictEqual(internal.statusCode, 200)
})

test('GET /latencies needs read access on every application', async (t) => {
  const server = await setup(t)

  for (const user of [allViewer, superAdmin]) {
    const res = await server.inject({ method: 'GET', url: '/latencies', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 200, user.id)
  }

  for (const user of [appAdmin, none]) {
    const res = await server.inject({ method: 'GET', url: '/latencies', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
  }

  const internal = await server.inject({ method: 'GET', url: '/latencies' })
  assert.strictEqual(internal.statusCode, 200)
})

test('GET /dump is a system write for users and unchanged for machines', async (t) => {
  const server = await setup(t)

  const allAdmin = { id: 'u4', role: 'user', grants: { all: 'admin', apps: {} } }
  for (const user of [allAdmin, appAdmin]) {
    const res = await server.inject({ method: 'GET', url: '/dump', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
  }

  const admin = await server.inject({ method: 'GET', url: '/dump', headers: asUser(superAdmin) })
  assert.strictEqual(admin.statusCode, 503)

  const machine = await server.inject({
    method: 'GET',
    url: '/dump',
    headers: { 'x-plt-machine-id': 'm1', 'x-plt-machine-namespace': 'ns' }
  })
  assert.strictEqual(machine.statusCode, 503)
})
