'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { getComposerWithService } = require('./helper')
const { MockAgent, setGlobalDispatcher, getGlobalDispatcher } = require('undici')
const fastify = require('fastify')
const { principalHeader, X_USER_HEADER_BUDGET } = require('../lib/plugins/authorization')
test('should set x-user header when proxying a request to an internal service', async (t) => {
  // starts a dummy echo server
  const headersEchoServer = fastify()
  headersEchoServer.get('/headers', async (request) => {
    return { headers: request.headers }
  })
  const headersEchoOrigin = await headersEchoServer.listen({ port: 0 })

  // create composer to route request to that echo server
  const server = await getComposerWithService(t, [
    {
      id: 'headers-echo',
      origin: headersEchoOrigin
    }
  ])

  const testUser = {
    id: 123456,
    email: 'foo@bar.com',
    username: 'foobar'
  }
  const agent = new MockAgent()
  const gd = getGlobalDispatcher()

  setGlobalDispatcher(agent)
  agent
    .get('http://user-manager.plt.local')
    .intercept({
      method: 'POST',
      path: '/authorize'
    }).reply((options) => {
      assert.equal(options.headers.cookie, 'auth-cookie-name=this-is-a-mocked-cookie')
      return {
        statusCode: 200,
        data: {
          authorized: true,
          user: testUser
        }
      }
    })

  t.after(() => {
    server.close()
    headersEchoServer.close()
    setGlobalDispatcher(gd)
  })

  const res = await server.inject({
    method: 'GET',
    path: 'headers-echo/headers',
    headers: {
      cookie: 'auth-cookie-name=this-is-a-mocked-cookie'
    }
  })
  const userInHeaders = res.json().headers['x-user']
  assert.equal(res.statusCode, 200)
  assert.deepEqual(userInHeaders, JSON.stringify(testUser))
})

async function echoGateway (t) {
  const headersEchoServer = fastify()
  headersEchoServer.all('/*', async (request) => {
    return { headers: request.headers }
  })
  const headersEchoOrigin = await headersEchoServer.listen({ port: 0 })
  const server = await getComposerWithService(t, [
    { id: 'headers-echo', origin: headersEchoOrigin },
    // a service id that matches a whitelisted route prefix
    { id: 'traffic-inspector', origin: headersEchoOrigin }
  ])
  t.after(() => {
    server.close()
    headersEchoServer.close()
  })
  return server
}

function mockAuthorize (t, user) {
  const agent = new MockAgent()
  const gd = getGlobalDispatcher()
  setGlobalDispatcher(agent)
  t.after(() => setGlobalDispatcher(gd))
  agent
    .get('http://user-manager.plt.local')
    .intercept({ method: 'POST', path: '/authorize' })
    .reply(200, { authorized: true, user })
    .persist()
  return agent
}

test('a forged x-user on a whitelisted route is not proxied', async (t) => {
  const server = await echoGateway(t)
  const res = await server.inject({
    method: 'POST',
    path: '/traffic-inspector/requests',
    headers: {
      'x-user': JSON.stringify({ id: 'x', role: 'super-admin', grantsRef: 'x' }),
      'x-plt-machine-id': 'forged',
      'x-plt-machine-namespace': 'forged'
    },
    body: {}
  })
  assert.equal(res.statusCode, 200)
  const headers = res.json().headers
  assert.equal(headers['x-user'], undefined)
  assert.equal(headers['x-plt-machine-id'], undefined)
  assert.equal(headers['x-plt-machine-namespace'], undefined)
})

test('a forged x-user on a cookie request is replaced by the authorized principal', async (t) => {
  const principal = { id: 'u1', email: 'a@b.c', username: 'a', role: 'user', grants: { all: 'viewer', apps: {} } }
  mockAuthorize(t, principal)
  const server = await echoGateway(t)

  const res = await server.inject({
    method: 'GET',
    path: '/headers-echo/headers',
    headers: {
      cookie: 'auth-cookie-name=this-is-a-mocked-cookie',
      'x-user': JSON.stringify({ id: 'x', role: 'super-admin' })
    }
  })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.json().headers['x-user']), principal)
})

test('a principal over the header budget is sent as a grants reference', async (t) => {
  const apps = {}
  for (let i = 0; i < 400; i++) {
    apps[`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`] = i % 2 ? 'admin' : 'viewer'
  }
  const principal = { id: 'u1', email: 'a@b.c', username: 'a', role: 'user', grants: { all: null, apps } }
  mockAuthorize(t, principal)
  const server = await echoGateway(t)

  const res = await server.inject({
    method: 'GET',
    path: '/headers-echo/headers',
    headers: { cookie: 'auth-cookie-name=this-is-a-mocked-cookie' }
  })
  assert.equal(res.statusCode, 200)
  const header = res.json().headers['x-user']
  assert.ok(Buffer.byteLength(header) <= X_USER_HEADER_BUDGET)
  assert.deepEqual(JSON.parse(header), { id: 'u1', email: 'a@b.c', username: 'a', role: 'user', grantsRef: 'u1' })
})

test('principalHeader keeps a small principal inline', () => {
  const principal = { id: 'u1', role: 'user', grants: { all: 'admin', apps: {} } }
  assert.equal(principalHeader(principal), JSON.stringify(principal))
  const token = { type: 'deploy-token', id: 't', applicationId: 'a' }
  assert.equal(principalHeader(token), JSON.stringify(token))
})
