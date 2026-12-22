'use strict'

const { beforeEach, afterEach } = require('node:test')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { setGlobalDispatcher, Agent } = require('undici')
const platformaticDb = require('@platformatic/db')

async function buildDbServer (t, config) {
  const capability = await platformaticDb.create(join(__dirname, '..'), config)
  await capability.init()
  const server = capability.getApplication()
  server.__capability = capability
  if (t) {
    t.after(() => capability.stop())
  }
  return server
}
const fastify = require('fastify')
const fp = require('fastify-plugin')
const createConnectionPool = require('@databases/pg')
const Redis = require('iovalkey')
const { scanKeys } = require('../../../lib/redis-utils')
const serviceConfig = require('../platformatic.json')

const connectionString = 'postgres://postgres:postgres@127.0.0.1:5433/scaler'
const valkeyConnectionString = 'redis://localhost:6343'

setGlobalDispatcher(new Agent({
  keepAliveTimeout: 10,
  keepAliveMaxTimeout: 10
}))

async function getConfig () {
  const config = {}
  config.server = {
    port: 5555,
    logger: { level: 'silent' }
  }
  config.db = {
    connectionString,
    // Same generated routes as production
    graphql: serviceConfig.db.graphql,
    openapi: {
      ignoreRoutes: serviceConfig.db.openapi.ignoreRoutes
    },
    limit: {
      default: 100,
      max: 100000
    }
  }

  config.migrations = {
    dir: join(__dirname, '..', 'migrations'),
    autoApply: true
  }

  config.plugins = {
    paths: [
      join(__dirname, '..', 'plugins'),
      join(__dirname, '..', 'routes')
    ]
  }
  config.runtime = {
    metrics: {
      port: 0
    }
  }
  return { config }
}

const defaultEnv = {
  PLT_MACHINIST_URL: 'http://localhost:3052',
  PLT_SCALER_DATABASE_URL: connectionString,
  PLT_ICC_VALKEY_CONNECTION_STRING: valkeyConnectionString,
  PLT_SCALER_PROMETHEUS_URL: 'http://localhost:9090',
  PLT_SCALER_DEBOUNCE: 10000
}

function setUpEnvironment (env = {}) {
  const finalEnv = { ...defaultEnv, ...env }
  Object.assign(process.env, finalEnv)
}

async function buildServer (t, options = {}) {
  setUpEnvironment(options)
  const { config } = await getConfig()
  const server = await buildDbServer(t, config)

  await cleanDb(server)
  await cleanValkeyData()

  return server
}

async function buildServerWithPlugins (t, options = {}, plugins = []) {
  setUpEnvironment(options)
  const { config } = await getConfig()
  config.plugins = {
    paths: []
  }

  const server = await buildDbServer(t, config)

  await cleanDb(server)

  for (const plugin of plugins) {
    await server.register(plugin)
  }

  return server
}

async function cleanDb (app) {
  const { db, sql } = app.platformatic
  try {
    await db.query(sql`DELETE FROM "signals"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "scale_events"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "controllers"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "application_scale_configs"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "applied_limits"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "schedule_tags"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "schedules"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "tags"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "suggestions"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "flamegraphs"`)
  } catch (err) {}
  try {
    await db.query(sql`DELETE FROM "alerts"`)
  } catch (err) {}
}

let pool = null
beforeEach(cleandb)
afterEach(async () => {
  if (pool) {
    await pool.dispose()
    pool = null
  }
})

async function cleandb () {
  pool = createConnectionPool({
    connectionString,
    bigIntMode: 'bigint'
  })

  const sql = createConnectionPool.sql

  try {
    await pool.query(sql`DELETE FROM application_scale_configs;`)
    await pool.query(sql`DELETE FROM controllers;`)
    await pool.query(sql`DELETE FROM scale_events;`)
    await pool.query(sql`DELETE FROM applied_limits;`)
    await pool.query(sql`DELETE FROM schedule_tags;`)
    await pool.query(sql`DELETE FROM schedules;`)
    await pool.query(sql`DELETE FROM tags;`)
    await pool.query(sql`DELETE FROM suggestions;`)
  } catch {}
}

function generateMachineHeaders (machineId, namespace = 'platformatic') {
  return {
    'x-plt-machine-id': machineId,
    'x-plt-machine-namespace': namespace
  }
}

const createExecutor = (executor) => fp(async function (app) {
  app.decorate('scalerExecutor', executor)
}, {
  name: 'scaler-executor',
  dependencies: []
})

async function startMachinist (t, opts = {}) {
  const machinist = fastify({ keepAliveTimeout: 1 })

  machinist.get('/k8s/controllers/:namespace', async (req) => {
    const machineId = req.query.machineId
    const defaultController = {
      name: 'test-controller',
      replicas: 1,
      labels: {},
      providerMetadata: { kind: 'Deployment', apiVersion: 'apps/v1' }
    }
    const controller = opts.getPodController?.(machineId) ?? defaultController
    return { controllers: [controller] }
  })

  machinist.get('/k8s/controllers/:namespace/:name', async (req) => {
    const { name } = req.params
    const { kind, apiVersion } = req.query
    const defaultController = {
      name,
      replicas: 1,
      labels: {},
      providerMetadata: { kind, apiVersion },
      machines: []
    }
    const controller = opts.getController?.(name, { kind, apiVersion }) ?? defaultController
    return { controller }
  })

  machinist.post('/k8s/controllers/:namespace/:name', async (req) => {
    const { namespace, name } = req.params
    const { replicas, remove } = req.body
    const providerMetadata = { ...req.query }
    opts.setPodController?.({ controllerId: name, namespace, replicas, providerMetadata, remove })
    // What machinist did with the machines to remove first, when some were named: see opts.removal
    const removal = remove ? opts.removal?.(remove) : undefined
    return removal ? { name, replicas, labels: {}, providerMetadata, removal } : { name, replicas, labels: {}, providerMetadata }
  })

  t?.after(async () => {
    await machinist.close()
  })

  await machinist.listen({ port: 3052 })
  return machinist
}

async function setupMockPrometheusServer (responses = {}) {
  const server = fastify({ keepAliveTimeout: 1 })

  server.get('/api/v1/query_range', async (request, reply) => {
    const { query } = request.query
    let responseData = null

    if (query.includes('nodejs_heap_size_total_bytes') && query.includes('applicationId')) {
      responseData = responses.heapSize
    } else if (query.includes('nodejs_eventloop_utilization') && query.includes('applicationId')) {
      responseData = responses.eventLoop
    } else if (query === 'nodejs_heap_size_total_bytes') {
      responseData = responses.allHeapSize
    } else if (query === 'nodejs_eventloop_utilization') {
      responseData = responses.allEventLoop
    }

    if (responseData) {
      return responseData
    }

    return reply.status(404).send({ status: 'error', error: 'No data found for query' })
  })

  const address = await server.listen({ port: 0 })

  return {
    server,
    address,
    close: async () => {
      await server.close()
    }
  }
}

// Helper function to clean Redis data
async function cleanValkeyData () {
  const redis = new Redis(valkeyConnectionString)
  try {
    const scalerKeys = await scanKeys(redis, 'scaler:*')
    const reactiveKeys = await scanKeys(redis, 'reactive:*')
    const flamegraphsKeys = await scanKeys(redis, 'flamegraphs:*')
    const allKeys = [...scalerKeys, ...reactiveKeys, ...flamegraphsKeys]
    if (allKeys.length > 0) {
      await redis.del(...allKeys)
    }
  } finally {
    await redis.quit()
  }
}

function createAlert (applicationId, serviceId) {
  return {
    id: randomUUID(),
    serviceId,
    service: serviceId,
    applicationId,
    currentHealth: {
      elu: 0.5,
      heapUsed: 100,
      heapTotal: 200
    },
    unhealthy: true,
    healthConfig: {
      enabled: true,
      interval: 60,
      gracePeriod: 120,
      maxUnhealthyChecks: 3,
      maxELU: 0.8,
      maxHeapUsed: 150,
      maxHeapTotal: 250
    }
  }
}

module.exports = {
  setUpEnvironment,
  buildServer,
  buildServerWithPlugins,
  cleandb,
  cleanValkeyData,
  generateMachineHeaders,
  getConfig,
  createExecutor,
  valkeyConnectionString,
  connectionString,
  startMachinist,
  setupMockPrometheusServer,
  createAlert
}
