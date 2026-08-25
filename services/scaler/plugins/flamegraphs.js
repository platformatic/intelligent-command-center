'use strict'

const fp = require('fastify-plugin')
const { scanKeys } = require('../../../lib/redis-utils')

async function plugin (app) {
  const valkey = app.store.valkey

  app.decorate('getApplicationFlamegraphs', async (applicationId, { limit = 50, offset = 0 } = {}) => {
    const { db, sql } = app.platformatic

    const [flamegraphs, countResult] = await Promise.all([
      db.query(sql`
        SELECT
          f.id,
          f.application_id as "applicationId",
          f.service_id as "serviceId",
          f.pod_id as "podId",
          f.profile_type as "type",
          f.created_at as "createdAt",
          COUNT(a.id) as "alertsCount"
        FROM flamegraphs f
        LEFT JOIN alerts a ON f.id = a.flamegraph_id
        WHERE f.application_id = ${applicationId}
        GROUP BY f.id
        ORDER BY f.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `),
      db.query(sql`
        SELECT COUNT(*) as total FROM flamegraphs
        WHERE application_id = ${applicationId}
      `)
    ])

    return { flamegraphs, total: parseInt(countResult[0].total) }
  })

  app.decorate('getProfilingStates', async (applicationId) => {
    const pattern = `flamegraphs:state:{${applicationId}}:*`
    const keys = await scanKeys(valkey, pattern)

    if (keys.length === 0) {
      return []
    }

    // Use MGET for efficient batch retrieval
    // Hash tags ensure all keys are on same slot (AWS ElastiCache Cluster compatibility)
    const values = await valkey.mget(keys)

    const profilingStates = []
    for (const value of values) {
      if (value) {
        const states = JSON.parse(value)
        profilingStates.push(...states)
      }
    }
    return profilingStates
  })

  app.decorate('saveProfilingStates', async (applicationId, podId, expiresIn, states) => {
    for (const state of states) {
      state.podId = podId
    }

    const key = generateProfilingStateKey(applicationId, podId)
    const value = JSON.stringify(states)
    // Atomically set with expiration (convert milliseconds to seconds)
    const expiresInSeconds = Math.ceil(expiresIn / 1000)
    await valkey.set(key, value, 'EX', expiresInSeconds)
  })

  // Desired per-pod profiling state, set when the UI toggles profiling on a
  // pod. It marks the toggle as pending until the pod reports a matching
  // state; the TTL bounds how long a pod which never reports (e.g. an older
  // watt-extra) can be shown as pending.
  const DESIRED_STATE_TTL_SECONDS = 300

  app.decorate('saveDesiredProfilingState', async (applicationId, podId, desired) => {
    const key = generateDesiredStateKey(applicationId, podId)
    const value = JSON.stringify({
      podId,
      ...desired,
      updatedAt: new Date().toISOString()
    })
    await valkey.set(key, value, 'EX', DESIRED_STATE_TTL_SECONDS)
  })

  app.decorate('getDesiredProfilingStates', async (applicationId) => {
    const pattern = `flamegraphs:desired:{${applicationId}}:*`
    const keys = await scanKeys(valkey, pattern)

    if (keys.length === 0) {
      return []
    }

    const values = await valkey.mget(keys)

    const desired = []
    for (const value of values) {
      if (value) {
        desired.push(JSON.parse(value))
      }
    }
    return desired
  })

  function generateProfilingStateKey (applicationId, podId) {
    // Hash tags {applicationId} ensure all pods for same app are on same Redis slot
    // This allows MGET to work in cluster mode (AWS ElastiCache)
    return `flamegraphs:state:{${applicationId}}:${podId}`
  }

  function generateDesiredStateKey (applicationId, podId) {
    return `flamegraphs:desired:{${applicationId}}:${podId}`
  }
}

module.exports = fp(plugin, {
  name: 'flamegraphs',
  dependencies: ['env', 'store']
})
