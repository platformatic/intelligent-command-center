'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { once } = require('node:events')
const Fastify = require('fastify')

const { applicationGuard } = require('../lib/application-guard')

const ARCHIVED = '00000000-0000-0000-0000-0000000000aa'
const ACTIVE = '00000000-0000-0000-0000-0000000000bb'

// A stand-in for control-plane's `GET /applications/`, which the guard queries
// with `where.deleted.eq=false`: an archived application simply matches nothing.
async function startControlPlaneMock (t, { archived = [ARCHIVED], statusCode = 200 } = {}) {
  const requests = []

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const applicationId = url.searchParams.get('where.id.eq')
    requests.push(applicationId)

    if (statusCode !== 200) {
      res.writeHead(statusCode, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ message: 'nope' }))
    }

    const found = archived.includes(applicationId) ? [] : [{ id: applicationId }]
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(found))
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  return { url: `http://127.0.0.1:${server.address().port}`, requests }
}

async function buildApp (t, controlPlaneUrl, opts) {
  const previous = process.env.PLT_CONTROL_PLANE_URL
  process.env.PLT_CONTROL_PLANE_URL = controlPlaneUrl
  t.after(() => { process.env.PLT_CONTROL_PLANE_URL = previous })

  const app = Fastify({ logger: false })
  await app.register(applicationGuard(opts))
  t.after(() => app.close())

  return app
}

test('reports archived applications as inactive', async (t) => {
  const controlPlane = await startControlPlaneMock(t)
  const app = await buildApp(t, controlPlane.url)

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  assert.equal(await app.isApplicationActive(ARCHIVED), false)
})

test('memoises answers instead of asking control-plane every time', async (t) => {
  const controlPlane = await startControlPlaneMock(t)
  const app = await buildApp(t, controlPlane.url)

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  assert.equal(await app.isApplicationActive(ACTIVE), true)
  assert.equal(await app.isApplicationActive(ARCHIVED), false)
  assert.equal(await app.isApplicationActive(ARCHIVED), false)

  // A negative answer is worth caching too, so a runtime that keeps reporting
  // for an archived application does not hammer control-plane.
  assert.deepEqual(controlPlane.requests, [ACTIVE, ARCHIVED])
})

test('re-asks control-plane once the ttl has elapsed', async (t) => {
  const controlPlane = await startControlPlaneMock(t)
  const app = await buildApp(t, controlPlane.url, { ttl: 20 })

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(await app.isApplicationActive(ACTIVE), true)

  assert.deepEqual(controlPlane.requests, [ACTIVE, ACTIVE])
})

test('evicts least recently used entries instead of growing without bound', async (t) => {
  const controlPlane = await startControlPlaneMock(t)
  const app = await buildApp(t, controlPlane.url, { max: 1 })

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  assert.equal(await app.isApplicationActive(ARCHIVED), false)
  // Caching ARCHIVED pushed ACTIVE out of a one-entry cache.
  assert.equal(await app.isApplicationActive(ACTIVE), true)

  assert.deepEqual(controlPlane.requests, [ACTIVE, ARCHIVED, ACTIVE])
})

test('forgetApplication drops a memoised answer', async (t) => {
  const controlPlane = await startControlPlaneMock(t)
  const app = await buildApp(t, controlPlane.url)

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  app.forgetApplication(ACTIVE)
  assert.equal(await app.isApplicationActive(ACTIVE), true)

  assert.deepEqual(controlPlane.requests, [ACTIVE, ACTIVE])
})

test('fails closed with an error code when control-plane errors', async (t) => {
  const controlPlane = await startControlPlaneMock(t, { statusCode: 500 })
  const app = await buildApp(t, controlPlane.url)

  await assert.rejects(
    app.isApplicationActive(ACTIVE),
    (err) => {
      assert.equal(err.code, 'PLT_ICC_APPLICATION_CHECK_FAILED')
      assert.equal(err.statusCode, 503)
      return true
    }
  )
})

test('fails open without caching when asked to', async (t) => {
  const controlPlane = await startControlPlaneMock(t, { statusCode: 500 })
  const app = await buildApp(t, controlPlane.url, { failOpen: true })

  assert.equal(await app.isApplicationActive(ACTIVE), true)
  // Optimism must not be memoised: the next call has to try again.
  assert.equal(await app.isApplicationActive(ACTIVE), true)

  assert.deepEqual(controlPlane.requests, [ACTIVE, ACTIVE])
})
