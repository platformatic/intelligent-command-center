'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const Fastify = require('fastify')
const updatesRoutes = require('../../lib/routes/updates')

test('only ICC services can publish UI and application updates', async (t) => {
  const previousSecret = process.env.PLT_ICC_SESSION_SECRET
  process.env.PLT_ICC_SESSION_SECRET = 'test-secret'
  t.after(() => {
    if (previousSecret === undefined) delete process.env.PLT_ICC_SESSION_SECRET
    else process.env.PLT_ICC_SESSION_SECRET = previousSecret
  })

  const app = Fastify()
  const published = []
  app.decorate('emitUpdate', (message, opts) => published.push({ message, opts }))
  await app.register(updatesRoutes, { prefix: '/api' })
  t.after(() => app.close())

  for (const url of ['/api/updates/icc', '/api/updates/applications/app-a']) {
    for (const headers of [{}, { 'x-plt-icc-session-secret': 'wrong' }]) {
      const res = await app.inject({ method: 'POST', url, headers, payload: { topic: 'ui-updates/access' } })
      assert.equal(res.statusCode, 403, `${url} ${res.body}`)
    }
  }
  assert.equal(published.length, 0)

  const res = await app.inject({
    method: 'POST',
    url: '/api/updates/icc',
    headers: { 'x-plt-icc-session-secret': 'test-secret' },
    payload: { topic: 'ui-updates/access', type: 'access-changed', scope: 'authenticated', data: {} }
  })
  assert.equal(res.statusCode, 204, res.body)
  assert.deepEqual(published, [{
    message: { topic: 'ui-updates/access', type: 'access-changed', scope: 'authenticated', data: {} },
    opts: { namespace: 'icc' }
  }])
})
