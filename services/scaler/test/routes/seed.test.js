'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fp = require('fastify-plugin')
const { buildServerWithPlugins } = require('../helper')
const envPlugin = require('../../plugins/env')
const seedRoutes = require('../../routes/seed')

// Stands in for plugins/planner/seed.js: these tests cover the route gate, not the seeding.
const seedStub = fp(async function (app) {
  app.decorate('seedAppTimeWindows', async ({ applicationName }) => ({ applicationName, seeded: true }))
}, { name: 'seed' })

const PLUGINS = [envPlugin, seedStub, seedRoutes]

const seedRequest = {
  method: 'POST',
  url: '/applications/seed',
  payload: { applicationName: 'leads-demo', windows: [] }
}

test('seed endpoint is not registered by default', async (t) => {
  delete process.env.PLT_SCALER_SEED_API_ENABLED
  const server = await buildServerWithPlugins(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' }, PLUGINS)

  assert.equal(server.env.PLT_SCALER_SEED_API_ENABLED, false)
  const res = await server.inject(seedRequest)
  assert.equal(res.statusCode, 404)
})

test('seed endpoint is not registered when PLT_SCALER_SEED_API_ENABLED=false', async (t) => {
  t.after(() => { delete process.env.PLT_SCALER_SEED_API_ENABLED })
  const server = await buildServerWithPlugins(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SEED_API_ENABLED: 'false'
  }, PLUGINS)

  const res = await server.inject(seedRequest)
  assert.equal(res.statusCode, 404)
})

test('seed endpoint works when PLT_SCALER_SEED_API_ENABLED=true', async (t) => {
  t.after(() => { delete process.env.PLT_SCALER_SEED_API_ENABLED })
  const server = await buildServerWithPlugins(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SEED_API_ENABLED: 'true'
  }, PLUGINS)

  const res = await server.inject(seedRequest)
  assert.equal(res.statusCode, 200, res.body)
  assert.deepEqual(res.json(), { applicationName: 'leads-demo', seeded: true })
})
