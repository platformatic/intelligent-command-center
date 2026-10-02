'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const Fastify = require('fastify')
const { getServer, mockAuthorizeEndpoint } = require('../helper')
const configRoutes = require('../../lib/routes/config')

test('should return the config', async (t) => {
  const server = await getServer(t, {
    PLT_FEATURE_CACHE: true,
    PLT_FEATURE_CACHE_RECOMMENDATIONS: true,
    PLT_FEATURE_RISK_SERVICE_DUMP: true,
    PLT_FEATURE_FFC: true,
    PLT_APPS_DOMAIN: 'apps.plt.local'
  })

  mockAuthorizeEndpoint(null, (method, path, cookie) => {
    assert.equal(cookie, 'AUTH_COOKIE')
    assert.equal(method, 'GET')
    assert.equal(path, '/api/config')
    return {
      user: {},
      authorized: true
    }
  })

  const { statusCode, headers, body } = await server.inject({
    method: 'GET',
    url: '/api/config',
    headers: {
      cookie: 'auth-cookie-name=AUTH_COOKIE'
    }
  })
  assert.equal(statusCode, 200)
  assert.equal(headers['content-type'], 'application/json; charset=utf-8')
  assert.deepEqual(JSON.parse(body), {
    cache: true,
    'apps-domain': 'apps.plt.local',
    'cache-recommendations': true,
    'risk-service-dump': true,
    'fusion-fission-cascade': true,
    'skew-protection': false,
    'invite-users': false,
    provider: 'k8s',
    'scaler-algorithm-version': 'v1',
    workflow: false
  })
})

test('should expose the infrastructure provider', async (t) => {
  const server = Fastify()
  server.decorate('config', {
    PLT_MACHINIST_PROVIDER: 'ecs'
  })
  await server.register(configRoutes)
  t.after(() => server.close())

  const { statusCode, body } = await server.inject({
    method: 'GET',
    url: '/config'
  })

  assert.equal(statusCode, 200)
  assert.equal(JSON.parse(body).provider, 'ecs')
})

test('should return the config with scaler algorithm version v2', async (t) => {
  const server = await getServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2'
  })

  mockAuthorizeEndpoint(null, (method, path, cookie) => {
    assert.equal(cookie, 'AUTH_COOKIE')
    assert.equal(method, 'GET')
    assert.equal(path, '/api/config')
    return {
      user: {},
      authorized: true
    }
  })

  const { statusCode, headers, body } = await server.inject({
    method: 'GET',
    url: '/api/config',
    headers: {
      cookie: 'auth-cookie-name=AUTH_COOKIE'
    }
  })
  assert.equal(statusCode, 200)
  assert.equal(headers['content-type'], 'application/json; charset=utf-8')
  const config = JSON.parse(body)
  assert.equal(config['scaler-algorithm-version'], 'v2')
  await server.close()
})

test('the invite users flag is read from the environment', async (t) => {
  process.env.PLT_FEATURE_INVITE_USERS = 'true'
  t.after(() => { delete process.env.PLT_FEATURE_INVITE_USERS })

  const server = Fastify()
  await server.register(require('../../lib/plugins/config'))
  await server.register(configRoutes)
  t.after(() => server.close())

  const { body } = await server.inject({ method: 'GET', url: '/config' })
  assert.equal(JSON.parse(body)['invite-users'], true)
})
