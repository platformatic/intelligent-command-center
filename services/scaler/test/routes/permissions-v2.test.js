'use strict'

// These tests start the scaler with the v2 algorithm, which is not in the OSS version.
// permissions.test.js covers the routes that exist with both algorithms.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer, cleanValkeyData } = require('../helper')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function personas (appId) {
  return {
    viewer: { id: 'u1', role: 'user', grants: { all: null, apps: { [appId]: 'viewer' } } },
    admin: { id: 'u2', role: 'user', grants: { all: null, apps: { [appId]: 'admin' } } },
    none: { id: 'u3', role: 'user', grants: { all: null, apps: {} } }
  }
}

function as (user) {
  return user ? { 'x-user': JSON.stringify(user) } : {}
}

async function buildV2Server (t) {
  await cleanValkeyData()
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  t.after(() => cleanValkeyData())
  return server
}

function schedulePayload () {
  const startsAtTs = Math.floor(Date.now() / DAY_MS) * DAY_MS + 14 * HOUR_MS
  return {
    name: 'Evening capacity',
    startsAt: new Date(startsAtTs).toISOString(),
    durationMinutes: 60,
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    minPods: 5
  }
}

test('path-scoped read routes require app:read', async (t) => {
  const server = await buildV2Server(t)
  const appId = randomUUID()
  const { viewer, none } = personas(appId)

  const urls = [
    `/applications/${appId}/scale-configs`,
    `/applications/${appId}/autoscaler-v2-config`,
    `/applications/${appId}/planner/config`,
    `/applications/${appId}/planner/history?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z`,
    `/applications/${appId}/planner/predictions?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z`,
    `/applications/${appId}/suggestions`,
    `/applications/${appId}/user-schedules`,
    `/api/v2/application/${appId}/pods/health`,
    `/api/v2/application/${appId}/count`
  ]

  for (const url of urls) {
    const denied = await server.inject({ method: 'GET', url, headers: as(none) })
    assert.equal(denied.statusCode, 403, url)
    assert.equal(denied.json().code, 'PLT_ICC_PERMISSION_DENIED', url)

    const allowed = await server.inject({ method: 'GET', url, headers: as(viewer) })
    assert.notEqual(allowed.statusCode, 403, url)

    const internal = await server.inject({ method: 'GET', url })
    assert.notEqual(internal.statusCode, 403, url)
  }
})

test('path-scoped write routes require app:write', async (t) => {
  const server = await buildV2Server(t)
  const appId = randomUUID()
  const { viewer, admin, none } = personas(appId)
  const suggestionId = randomUUID()

  const writes = [
    { url: `/applications/${appId}/scale-configs`, payload: { minPods: 1, maxPods: 3 } },
    { url: `/applications/${appId}/user-schedules`, payload: schedulePayload() },
    { url: `/applications/${appId}/user-schedules/${randomUUID()}/cancel`, payload: {} },
    { url: `/applications/${appId}/predictions`, payload: {} },
    { url: `/applications/${appId}/suggestions/${suggestionId}/accept`, payload: {} },
    { url: `/applications/${appId}/suggestions/${suggestionId}/cancel`, payload: {} },
    { url: `/applications/${appId}/pods/pod-1/profiling`, payload: { enabled: true } }
  ]

  for (const { url, payload } of writes) {
    for (const user of [viewer, none]) {
      const res = await server.inject({ method: 'POST', url, payload, headers: as(user) })
      assert.equal(res.statusCode, 403, `${user.id} ${url}`)
      assert.equal(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
    }
  }

  // Passes the permission check (then fails on the missing controller)
  const saved = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/scale-configs`,
    payload: { minPods: 1, maxPods: 3 },
    headers: as(admin)
  })
  assert.equal(saved.json().code, 'PLT_SCALER_APPLICATION_CONTROLLER_NOT_FOUND')

  const created = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/user-schedules`,
    payload: schedulePayload(),
    headers: as(admin)
  })
  assert.equal(created.statusCode, 200, created.body)

  const cancelled = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/user-schedules/${created.json().id}/cancel`,
    headers: as(admin)
  })
  assert.equal(cancelled.statusCode, 200, cancelled.body)

  const internal = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/user-schedules`,
    payload: schedulePayload()
  })
  assert.equal(internal.statusCode, 200, internal.body)
})
