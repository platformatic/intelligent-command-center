'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { request, MockAgent, setGlobalDispatcher } = require('undici')
const { getServer } = require('./helper')

const agent = new MockAgent()
setGlobalDispatcher(agent)

test('dev login is disabled by default', async (t) => {
  delete process.env.PLT_DEV_LOGIN_AS
  const app = await getServer(t)

  const res = await request(`${app.url}/api/login/dev?email=alice@example.com`)
  assert.equal(res.statusCode, 404)
  assert.equal((await res.body.json()).code, 'PLT_MAIN_DEV_LOGIN_DISABLED')
})

test('dev login logs in as an existing account', async (t) => {
  const app = await getServer(t, { PLT_DEV_LOGIN_AS: 'true' })
  t.after(() => { delete process.env.PLT_DEV_LOGIN_AS })

  agent
    .get('http://user-manager.plt.local')
    .intercept({ method: 'POST', path: '/login' })
    .reply((options) => {
      assert.deepEqual(JSON.parse(options.body), {
        email: 'alice@example.com',
        username: 'alice',
        externalId: 'dev|alice@example.com',
        role: 'user'
      })
      return {
        statusCode: 200,
        responseOptions: { headers: { 'set-cookie': 'auth-cookie-name=fake-cookie;' } },
        data: { id: '123e4567-e89b-12d3-a456-426614174000', email: 'alice@example.com', username: 'alice', role: 'user' }
      }
    })
  agent
    .get('http://activities.plt.local')
    .intercept({ method: 'POST', path: '/events' })
    .reply(200, {})

  const res = await request(`${app.url}/api/login/dev?email=%20Alice@Example.com`)
  assert.equal(res.statusCode, 302)
  assert.match(res.headers['set-cookie'], /auth-cookie-name=fake-cookie/)
})

test('dev login refuses an unknown account', async (t) => {
  const app = await getServer(t, { PLT_DEV_LOGIN_AS: 'true' })
  t.after(() => { delete process.env.PLT_DEV_LOGIN_AS })

  agent
    .get('http://user-manager.plt.local')
    .intercept({ method: 'POST', path: '/login' })
    .reply(403, {
      statusCode: 403,
      code: 'PLT_USER_MANAGER_UNKNOWN_USER',
      error: 'Forbidden',
      message: 'Unknown user nobody@example.com'
    })

  // Back to the login page with the reason, and no session.
  const res = await request(`${app.url}/api/login/dev?email=nobody@example.com`)
  assert.equal(res.statusCode, 302)
  assert.equal(res.headers.location, 'http://localhost:1234/?error=unknown_user&email=nobody%40example.com')
  assert.equal(res.headers['set-cookie'], undefined)
})

test('dev login validates the email', async (t) => {
  const app = await getServer(t, { PLT_DEV_LOGIN_AS: 'true' })
  t.after(() => { delete process.env.PLT_DEV_LOGIN_AS })

  const res = await request(`${app.url}/api/login/dev?email=not-an-email`)
  assert.equal(res.statusCode, 400)
})
