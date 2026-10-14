'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { writeFile, mkdir, rm } = require('node:fs/promises')
const path = require('node:path')
const fastify = require('fastify')
const configPlugin = require('../../lib/plugins/config')
const k8sTokenPlugin = require('../../lib/plugins/k8s-token')
const workflowRoutes = require('../../lib/routes/workflow')
const { encodeJwtPayload, setUpEnvironment } = require('../helper')

const testDir = path.join(__dirname, 'test-workflow-proxy')
const tokenPath = path.join(testDir, 'token')

async function startUpstream (t) {
  const upstream = fastify()
  let seenAuth = null
  upstream.get('/api/v1/apps/:appId/runs', async (request) => {
    seenAuth = request.headers.authorization
    return { data: [] }
  })
  await upstream.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => upstream.close())
  return { url: `http://127.0.0.1:${upstream.server.address().port}`, getAuth: () => seenAuth }
}

async function buildProxy (t, workflowUrl) {
  setUpEnvironment({ K8S_TOKEN_PATH: tokenPath, PLT_WORKFLOW_URL: workflowUrl })
  const app = fastify()
  await app.register(configPlugin)
  await app.register(k8sTokenPlugin)
  await app.register(workflowRoutes)
  t.after(() => app.close())
  return app
}

test('proxy forwards a token refreshed after startup, not the expired cached one', async (t) => {
  await mkdir(testDir, { recursive: true })
  t.after(() => rm(testDir, { recursive: true, force: true }))

  const upstream = await startUpstream(t)

  // Token loaded at startup is already expired (as happens on a long-lived pod).
  const expired = encodeJwtPayload(Math.floor(Date.now() / 1000) - 100)
  await writeFile(tokenPath, expired)

  const app = await buildProxy(t, upstream.url)

  // The kubelet rotates the projected token on disk to a fresh one.
  const fresh = encodeJwtPayload(Math.floor(Date.now() / 1000) + 3600)
  await writeFile(tokenPath, fresh)

  const res = await app.inject({ method: 'GET', url: '/workflow/apps/demo/runs?limit=10' })

  assert.equal(res.statusCode, 200)
  assert.equal(upstream.getAuth(), `Bearer ${fresh}`, 'proxy must send the rotated token')
  assert.notEqual(upstream.getAuth(), `Bearer ${expired}`, 'proxy must not send the expired token')
})

test('workflow routes check the grant on the Watt named in the path', async (t) => {
  await mkdir(testDir, { recursive: true })
  t.after(() => rm(testDir, { recursive: true, force: true }))
  await writeFile(tokenPath, encodeJwtPayload(Math.floor(Date.now() / 1000) + 3600))

  const APP_ID = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
  const upstream = fastify()
  upstream.get('/api/v1/apps/:appId/runs', async () => ({ data: [] }))
  upstream.post('/api/v1/apps/:appId/runs/:runId/replay', async () => ({ ok: true }))
  await upstream.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => upstream.close())

  const controlPlane = fastify()
  controlPlane.get('/applications/', async (req) => req.query['where.name.eq'] === 'demo' ? [{ id: APP_ID }] : [])
  await controlPlane.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => controlPlane.close())

  setUpEnvironment({
    K8S_TOKEN_PATH: tokenPath,
    PLT_WORKFLOW_URL: `http://127.0.0.1:${upstream.server.address().port}`,
    PLT_CONTROL_PLANE_URL: `http://127.0.0.1:${controlPlane.server.address().port}`
  })
  const app = fastify()
  await app.register(configPlugin)
  await app.register(k8sTokenPlugin)
  await app.register(require('../../lib/plugins/permissions'))
  app.addHook('onRequest', async (req) => {
    if (req.headers['x-test-user']) req.user = JSON.parse(req.headers['x-test-user'])
  })
  await app.register(workflowRoutes)
  t.after(() => app.close())

  const viewer = { id: 'v', role: 'user', grants: { all: null, apps: { [APP_ID]: 'viewer' } } }
  const admin = { id: 'a', role: 'user', grants: { all: null, apps: { [APP_ID]: 'admin' } } }
  const none = { id: 'n', role: 'user', grants: { all: null, apps: {} } }

  async function call (user, method, url) {
    return app.inject({ method, url, headers: { 'x-test-user': JSON.stringify(user) }, body: method === 'POST' ? {} : undefined })
  }

  assert.equal((await call(viewer, 'GET', '/workflow/apps/demo/runs')).statusCode, 200)
  assert.equal((await call(none, 'GET', '/workflow/apps/demo/runs')).statusCode, 403)
  assert.equal((await call(viewer, 'POST', '/workflow/apps/demo/runs/r1/replay')).statusCode, 403)
  assert.equal((await call(admin, 'POST', '/workflow/apps/demo/runs/r1/replay')).statusCode, 200)
  assert.equal((await call(admin, 'GET', '/workflow/apps/unknown/runs')).statusCode, 403)

  // Internal callers carry no user.
  assert.equal((await app.inject({ method: 'GET', url: '/workflow/apps/demo/runs' })).statusCode, 200)
})

test('the proxy forwards the workflow service error code', async (t) => {
  await mkdir(testDir, { recursive: true })
  t.after(() => rm(testDir, { recursive: true, force: true }))
  await writeFile(tokenPath, encodeJwtPayload(Math.floor(Date.now() / 1000) + 3600))

  const upstream = fastify()
  upstream.get('/api/v1/apps/:appId/runs', async (req, reply) => {
    // The body the workflow service really sends: its error handler drops `code`.
    reply.code(404)
    return { statusCode: 404, error: `Application ${req.params.appId} not found`, message: `Application ${req.params.appId} not found` }
  })
  await upstream.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => upstream.close())

  const app = await buildProxy(t, `http://127.0.0.1:${upstream.server.address().port}`)
  const res = await app.inject({ method: 'GET', url: '/workflow/apps/leads-demo/runs?limit=10' })
  assert.equal(res.statusCode, 404)
  assert.equal(res.json().message, 'Application leads-demo not found')
})
