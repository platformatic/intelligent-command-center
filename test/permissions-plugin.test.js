'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const Fastify = require('fastify')

const permissionsPlugin = require('../lib/permissions-plugin')
const { applicationFilter } = require('../lib/permissions-plugin')
const permissions = require('../lib/permissions')
const { applicationIdFromPath } = require('../lib/application-id-from-path')
const { isWriteRequest } = require('../lib/mutating-routes')

const A = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
const B = '0b8f5d3c-2e4a-4c7b-8f1d-9a6e5c4b3a21'

const personas = {
  superAdmin: { id: 's', role: 'super-admin', grants: { all: 'admin', apps: {} } },
  allAdmin: { id: 'aa', role: 'user', grants: { all: 'admin', apps: {} } },
  allViewer: { id: 'av', role: 'user', grants: { all: 'viewer', apps: { [A]: 'admin' } } },
  appAdmin: { id: 'pa', role: 'user', grants: { all: null, apps: { [A]: 'admin' } } },
  appViewer: { id: 'pv', role: 'user', grants: { all: null, apps: { [A]: 'viewer' } } },
  none: { id: 'n', role: 'user', grants: { all: null, apps: {} } },
  deployToken: { type: 'deploy-token', id: 't', applicationId: A }
}

async function buildApp (t, opts = {}) {
  const app = Fastify()
  await app.register(permissionsPlugin, opts)
  app.get('/check', async (req) => {
    const { permission, applicationId } = req.query
    return {
      can: req.can(permission, applicationId),
      allowed: req.allowedApplicationIds(),
      filter: req.applicationFilter({ applicationId: { eq: B } })
    }
  })
  app.get('/assert', async (req) => {
    req.assertCan(req.query.permission, req.query.applicationId)
    return { ok: true }
  })
  t.after(() => app.close())
  return app
}

async function check (app, principal, permission, applicationId) {
  const headers = principal ? { 'x-user': JSON.stringify(principal) } : {}
  const res = await app.inject({ url: '/check', query: { permission, applicationId }, headers })
  assert.equal(res.statusCode, 200)
  return res.json()
}

test('can: persona matrix', async (t) => {
  const app = await buildApp(t)
  const expected = {
    superAdmin: { readA: true, writeA: true, readB: true, writeB: true, create: true, system: true },
    allAdmin: { readA: true, writeA: true, readB: true, writeB: true, create: true, system: false },
    allViewer: { readA: true, writeA: true, readB: true, writeB: false, create: false, system: false },
    appAdmin: { readA: true, writeA: true, readB: false, writeB: false, create: false, system: false },
    appViewer: { readA: true, writeA: false, readB: false, writeB: false, create: false, system: false },
    none: { readA: false, writeA: false, readB: false, writeB: false, create: false, system: false },
    deployToken: { readA: true, writeA: true, readB: false, writeB: false, create: false, system: false }
  }
  for (const [name, principal] of Object.entries(personas)) {
    const got = {
      readA: (await check(app, principal, 'app:read', A)).can,
      writeA: (await check(app, principal, 'app:write', A)).can,
      readB: (await check(app, principal, 'app:read', B)).can,
      writeB: (await check(app, principal, 'app:write', B)).can,
      create: (await check(app, principal, 'app:create')).can,
      system: (await check(app, principal, 'system:write')).can
    }
    assert.deepEqual(got, expected[name], name)
  }
})

test('a request without a principal is not restricted', async (t) => {
  const app = await buildApp(t)
  const res = await check(app, null, 'app:write', A)
  assert.equal(res.can, true)
  assert.equal(res.allowed, '*')
  assert.deepEqual(res.filter, { applicationId: { eq: B } })
})

test('allowedApplicationIds and applicationFilter', async (t) => {
  const app = await buildApp(t)
  assert.equal((await check(app, personas.allViewer, 'app:read')).allowed, '*')
  assert.deepEqual((await check(app, personas.appViewer, 'app:read')).allowed, [A])
  assert.deepEqual((await check(app, personas.deployToken, 'app:read')).allowed, [A])

  // An existing narrower condition is intersected, never widened.
  const filtered = await check(app, personas.appViewer, 'app:read')
  assert.deepEqual(filtered.filter.applicationId.in, ['00000000-0000-0000-0000-000000000000'])
})

test('applicationFilter merges conditions', () => {
  assert.deepEqual(applicationFilter('*', { x: { eq: 1 } }), { x: { eq: 1 } })
  assert.deepEqual(applicationFilter([A, B], {}), { applicationId: { in: [A, B] } })
  assert.deepEqual(applicationFilter([A, B], { applicationId: { eq: A } }), { applicationId: { in: [A] } })
  assert.deepEqual(applicationFilter([A], { applicationId: { in: [A, B] } }), { applicationId: { in: [A] } })
  assert.deepEqual(applicationFilter([A, B], { applicationId: { neq: A } }), { applicationId: { in: [B] } })
  assert.deepEqual(applicationFilter([A], {}, 'id'), { id: { in: [A] } })
  assert.deepEqual(
    applicationFilter([], { name: { eq: 'x' } }),
    { name: { eq: 'x' }, applicationId: { in: ['00000000-0000-0000-0000-000000000000'] } }
  )
})

test('assertCan throws a 403', async (t) => {
  const app = await buildApp(t)
  const res = await app.inject({
    url: '/assert',
    query: { permission: 'app:write', applicationId: A },
    headers: { 'x-user': JSON.stringify(personas.appViewer) }
  })
  assert.equal(res.statusCode, 403)
  assert.equal(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
})

test('a grants reference is resolved through user-manager and cached', async (t) => {
  const userManager = Fastify()
  let calls = 0
  userManager.get('/internal/grants/:userId', async (req, reply) => {
    calls++
    if (req.headers['x-plt-icc-session-secret'] !== 'test-secret') return reply.code(403).send({})
    return { id: req.params.userId, role: 'user', grants: { all: null, apps: { [A]: 'admin' } } }
  })
  process.env.PLT_USER_MANAGER_URL = await userManager.listen({ port: 0 })
  process.env.PLT_ICC_SESSION_SECRET = 'test-secret'
  t.after(async () => {
    await userManager.close()
    delete process.env.PLT_USER_MANAGER_URL
  })

  const app = await buildApp(t)
  const principal = { id: 'u1', role: 'user', grantsRef: 'u1' }
  assert.equal((await check(app, principal, 'app:write', A)).can, true)
  assert.equal((await check(app, principal, 'app:read', B)).can, false)
  assert.equal(calls, 1)
})

test('applicationIdFromPath', () => {
  assert.equal(applicationIdFromPath(`/control-plane/applications/${A}/versions?x=1`), A)
  assert.equal(applicationIdFromPath(`/api/v2/application/${A.toUpperCase()}`), A)
  assert.equal(applicationIdFromPath(`/metrics/kubernetes/apps/${A}`), A)
  assert.equal(applicationIdFromPath('/control-plane/applications/create'), null)
  assert.equal(applicationIdFromPath(`/control-plane/applications/${A}x`), null)
  assert.equal(applicationIdFromPath('/control-plane/applications'), null)
})

test('isWriteRequest', () => {
  assert.equal(isWriteRequest('DELETE', '/x'), true)
  assert.equal(isWriteRequest('GET', '/cron/jobs/1/run'), true)
  assert.equal(isWriteRequest('GET', '/cron/messages/1/cancel?x=1'), true)
  assert.equal(isWriteRequest('GET', '/cron/jobs/1'), false)
  assert.equal(isWriteRequest('HEAD', '/cron/jobs/1/run'), false)
})

test('mergeRole', () => {
  assert.equal(permissions.mergeRole('viewer', 'admin'), 'admin')
  assert.equal(permissions.mergeRole(null, undefined), null)
})
