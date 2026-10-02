'use strict'

const { beforeEach, afterEach } = require('node:test')
const { join } = require('path')
const http = require('node:http')
const { once } = require('node:events')
const { setGlobalDispatcher, Agent } = require('undici')
const platformaticDb = require('@platformatic/db')
const createConnectionPool = require('@databases/pg')
const platformaticJson = require('../platformatic.json')

const connectionString = 'postgres://postgres:postgres@127.0.0.1:5433/cron'

setGlobalDispatcher(new Agent({
  keepAliveTimeout: 10,
  keepAliveMaxTimeout: 10
}))

async function getConfig (enableMetrics) {
  const config = {}
  config.server = {
    port: 0,
    logger: { level: 'error' }
  }
  // GraphQL is off in platformatic.json, but the tests drive the scheduler
  // through it.
  config.db = {
    connectionString,
    graphql: true,
    openapi: platformaticJson.db.openapi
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
  // In v3 the Prometheus HTTP endpoint is bound by @platformatic/runtime
  // (see runtime/lib/prom-server.js). A standalone capability does not
  // bind a metrics port, so we expose the registry off `globalThis` and
  // let tests assert against it directly.
  return { config }
}

function setUpEnvironment (env = {}) {
  // No ICC internal jobs as default for tests
  Object.assign(process.env, { PLT_CRON_ICC_JOBS: '', PLT_FEATURE_SCALER_TRENDS_LEARNING: false }, env)
}

/**
 * Stand in for control-plane's `GET /applications/` entity endpoint, which the
 * application guard queries to decide whether an application is still active.
 *
 * @param {object} t node:test context
 * @param {object} [opts]
 * @param {string[]|null} [opts.archived] Application ids to report as archived.
 *   Every other id is reported as active.
 */
async function startControlPlaneMock (t, opts = {}) {
  const archived = new Set(opts.archived ?? [])

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://control-plane.plt.local')
    const applicationId = url.searchParams.get('where.id.eq')

    const applications = applicationId === null || archived.has(applicationId)
      ? []
      : [{ id: applicationId, name: `app-${applicationId}` }]

    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(applications))
  })

  server.listen(0)
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))

  return `http://127.0.0.1:${server.address().port}`
}

async function buildServer (t, env = {}) {
  // The guard resolves control-plane's URL at plugin registration time, so the
  // mock has to be up before the server boots.
  if (!env.PLT_CONTROL_PLANE_URL) {
    env = { ...env, PLT_CONTROL_PLANE_URL: await startControlPlaneMock(t) }
  }

  setUpEnvironment(env)
  const { config } = await getConfig()
  // v3 promotes the prom-client registry to a process-global, which
  // also means counter values bleed across tests in the same file.
  // Reset the registry before each boot so each test sees only its own
  // increments. The executor reuses metrics via registry.getSingleMetric
  // so re-init after clear() works.
  globalThis.platformatic?.prometheus?.registry?.resetMetrics?.()
  const capability = await platformaticDb.create(join(__dirname, '..'), config)
  await capability.init()
  const server = capability.getApplication()
  t.after(() => capability.stop())
  return server
}

let pool = null
beforeEach(cleandb)
afterEach(async () => {
  await pool.dispose()
  pool = null
})

async function getJobMessages (jobName) {
  const sql = createConnectionPool.sql
  const job = (await pool.query(sql`SELECT * FROM JOBS WHERE name = ${jobName};`))[0]
  const messages = await pool.query(sql`SELECT * FROM MESSAGES WHERE job_id = ${job.id};`)
  return messages
}

async function getJob (jobId) {
  const sql = createConnectionPool.sql
  const job = (await pool.query(sql`SELECT * FROM JOBS WHERE id = ${jobId};`))[0]
  return job
}

async function getJobFromName (name) {
  const sql = createConnectionPool.sql
  const job = (await pool.query(sql`SELECT * FROM JOBS WHERE name = ${name};`))[0]
  return job
}

async function cleandb () {
  pool = createConnectionPool({
    connectionString,
    bigIntMode: 'bigint'
  })

  const sql = createConnectionPool.sql

  try {
    // Delete all data from tables and reset sequences
    await pool.query(sql`TRUNCATE TABLE messages, jobs RESTART IDENTITY CASCADE;`)
  } catch (err) {
    // If truncate fails, try dropping tables (first run scenario)
    try {
      await pool.query(sql`DROP TABLE IF EXISTS messages CASCADE;`)
    } catch {}
    try {
      await pool.query(sql`DROP TABLE IF EXISTS jobs CASCADE;`)
    } catch {}
    try {
      await pool.query(sql`DROP TYPE IF EXISTS job_type_enum CASCADE;`)
    } catch {}
    try {
      await pool.query(sql`DROP TABLE IF EXISTS versions CASCADE;`)
    } catch {}
  }
}

module.exports.getConfig = getConfig
module.exports.buildServer = buildServer
module.exports.cleandb = cleandb
module.exports.getJobMessages = getJobMessages
module.exports.getJob = getJob
module.exports.getJobFromName = getJobFromName
module.exports.startControlPlaneMock = startControlPlaneMock
