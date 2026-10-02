'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer, cleanValkeyData } = require('../helper')
const permissions = require('../../../../lib/permissions')
const { PermissionDeniedError } = require('../../../../lib/errors')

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

test('POST /flamegraphs/requests requires app:write on the body application', async (t) => {
  const server = await buildServer(t)
  const appId = randomUUID()
  const { viewer, admin } = personas(appId)

  server.getApplicationInstances = async () => [{ machineId: 'pod-1', createdAt: 1 }]
  server.getApplicationLiveMachineIds = async () => null
  const commands = []
  server.sendPodCommand = async (podId, command) => {
    commands.push({ podId, command })
  }

  const payload = { applicationId: appId, serviceIds: ['service-1'], type: 'cpu' }

  const denied = await server.inject({ method: 'POST', url: '/flamegraphs/requests', payload, headers: as(viewer) })
  assert.equal(denied.statusCode, 403)
  assert.equal(commands.length, 0)

  const allowed = await server.inject({ method: 'POST', url: '/flamegraphs/requests', payload, headers: as(admin) })
  assert.equal(allowed.statusCode, 200, allowed.body)
  assert.deepEqual(allowed.json(), { success: true })
  assert.deepEqual(commands, [{ podId: 'pod-1', command: 'trigger-flamegraph' }])
})

test('flamegraph lists, states and downloads are scoped to visible applications', async (t) => {
  await cleanValkeyData()
  const server = await buildServer(t)
  t.after(() => cleanValkeyData())
  const appId = randomUUID()
  const otherAppId = randomUUID()
  const { viewer, none } = personas(appId)
  const { flamegraph } = server.platformatic.entities

  const own = await flamegraph.save({
    input: { applicationId: appId, serviceId: 's1', podId: 'pod-1', flamegraph: Buffer.from('a') }
  })
  const other = await flamegraph.save({
    input: { applicationId: otherAppId, serviceId: 's1', podId: 'pod-2', flamegraph: Buffer.from('b') }
  })

  const list = await server.inject({ method: 'GET', url: `/flamegraphs?applicationId=${appId}`, headers: as(viewer) })
  assert.equal(list.statusCode, 200)
  assert.equal(list.json().total, 1)

  const otherList = await server.inject({ method: 'GET', url: `/flamegraphs?applicationId=${otherAppId}`, headers: as(viewer) })
  assert.equal(otherList.statusCode, 200)
  assert.deepEqual(otherList.json(), { flamegraphs: [], total: 0 })

  const internalList = await server.inject({ method: 'GET', url: `/flamegraphs?applicationId=${otherAppId}` })
  assert.equal(internalList.json().total, 1)

  await server.saveProfilingStates(otherAppId, 'pod-2', 10000, [{ serviceId: 's1', isProfiling: true }])
  const states = await server.inject({ method: 'GET', url: `/flamegraphs/states?applicationId=${otherAppId}`, headers: as(viewer) })
  assert.equal(states.statusCode, 200)
  assert.deepEqual(states.json(), { states: [], desired: [] })
  const internalStates = await server.inject({ method: 'GET', url: `/flamegraphs/states?applicationId=${otherAppId}` })
  assert.equal(internalStates.json().states.length, 1)

  const download = await server.inject({ method: 'GET', url: `/flamegraphs/${own.id}/download`, headers: as(viewer) })
  assert.equal(download.statusCode, 200)
  const deniedDownload = await server.inject({ method: 'GET', url: `/flamegraphs/${other.id}/download`, headers: as(viewer) })
  assert.equal(deniedDownload.statusCode, 403)
  const noneDownload = await server.inject({ method: 'GET', url: `/flamegraphs/${own.id}/download`, headers: as(none) })
  assert.equal(noneDownload.statusCode, 403)

  // Generated get-by-id route is filtered by the entity hook
  const byId = await server.inject({ method: 'GET', url: `/flamegraphs/${own.id}`, headers: as(viewer) })
  assert.equal(byId.statusCode, 200)
  const otherById = await server.inject({ method: 'GET', url: `/flamegraphs/${other.id}`, headers: as(viewer) })
  assert.equal(otherById.statusCode, 404)
})

test('scale event and alert metrics resolve the application from the row', async (t) => {
  const server = await buildServer(t)
  const appId = randomUUID()
  const { viewer, none } = personas(appId)
  const { scaleEvent, alert } = server.platformatic.entities

  const event = await scaleEvent.save({
    input: { applicationId: appId, direction: 'up', replicas: 2, replicasDiff: 1 }
  })
  const savedAlert = await alert.save({
    input: {
      applicationId: appId,
      serviceId: 's1',
      podId: 'pod-1',
      elu: 0.9,
      heapUsed: 1,
      heapTotal: 2,
      unhealthy: true,
      scaleEventId: event.id
    }
  })

  for (const url of [`/scale-events/${event.id}/metrics`, `/alerts/${savedAlert.id}/metrics`]) {
    const denied = await server.inject({ method: 'GET', url, headers: as(none) })
    assert.equal(denied.statusCode, 403, url)
    assert.equal(denied.json().code, 'PLT_ICC_PERMISSION_DENIED')

    const allowed = await server.inject({ method: 'GET', url, headers: as(viewer) })
    assert.notEqual(allowed.statusCode, 403, url)
  }

  await alert.delete({ where: { id: { eq: savedAlert.id } } })
  await scaleEvent.delete({ where: { id: { eq: event.id } } })
})

test('generated routes: reads are filtered, writes and graphql are disabled', async (t) => {
  const server = await buildServer(t)
  const appId = randomUUID()
  const otherAppId = randomUUID()
  const { viewer, none } = personas(appId)
  const { scaleEvent } = server.platformatic.entities

  const own = await scaleEvent.save({
    input: { applicationId: appId, direction: 'up', replicas: 2, replicasDiff: 1 }
  })
  const other = await scaleEvent.save({
    input: { applicationId: otherAppId, direction: 'up', replicas: 2, replicasDiff: 1 }
  })

  const list = await server.inject({ method: 'GET', url: '/scaleEvents?totalCount=true', headers: as(viewer) })
  assert.equal(list.statusCode, 200)
  assert.deepEqual(list.json().map((e) => e.id), [own.id])
  assert.equal(list.headers['x-total-count'], '1')

  // An explicit filter on another application is intersected, not widened
  const filtered = await server.inject({
    method: 'GET',
    url: `/scaleEvents?where.applicationId.eq=${otherAppId}`,
    headers: as(viewer)
  })
  assert.equal(filtered.statusCode, 200)
  assert.deepEqual(filtered.json(), [])

  const noneList = await server.inject({ method: 'GET', url: '/scaleEvents', headers: as(none) })
  assert.equal(noneList.statusCode, 200)
  assert.deepEqual(noneList.json(), [])

  const internalList = await server.inject({
    method: 'GET',
    url: `/scaleEvents?where.applicationId.in=${appId},${otherAppId}`
  })
  assert.equal(internalList.json().length, 2)

  const otherById = await server.inject({ method: 'GET', url: `/scaleEvents/${other.id}`, headers: as(viewer) })
  assert.equal(otherById.statusCode, 404)

  const input = { applicationId: appId, direction: 'up', replicas: 1, replicasDiff: 1 }
  const writes = [
    { method: 'POST', url: '/scaleEvents', payload: input },
    { method: 'PUT', url: '/scaleEvents', payload: input },
    { method: 'PUT', url: `/scaleEvents/${own.id}`, payload: input },
    { method: 'DELETE', url: `/scaleEvents/${own.id}` },
    { method: 'POST', url: '/applicationScaleConfigs', payload: { applicationId: appId, minPods: 1, maxPods: 2 } },
    { method: 'DELETE', url: `/applicationPatternConfigs/${appId}` },
    { method: 'PUT', url: `/userSchedules/${randomUUID()}`, payload: {} }
  ]
  for (const write of writes) {
    const res = await server.inject({ ...write, headers: as(viewer) })
    assert.equal(res.statusCode, 404, `${write.method} ${write.url}`)
  }

  const graphql = await server.inject({ method: 'POST', url: '/graphql', payload: { query: '{ scaleEvents { id } }' } })
  assert.equal(graphql.statusCode, 404)
})

test('entity write hooks guard writes made with a request context', async (t) => {
  const server = await buildServer(t)
  const appId = randomUUID()
  const otherAppId = randomUUID()
  const { admin } = personas(appId)
  const { scaleEvent } = server.platformatic.entities

  const req = {
    user: admin,
    assertCan (permission, applicationId) {
      if (!permissions.can(this.user, permission, applicationId)) {
        throw new PermissionDeniedError(permission, applicationId)
      }
    },
    applicationFilter (where) {
      return where
    }
  }
  const ctx = { req }

  const other = await scaleEvent.save({
    input: { applicationId: otherAppId, direction: 'up', replicas: 2, replicasDiff: 1 }
  })

  await assert.rejects(
    scaleEvent.save({ ctx, input: { applicationId: otherAppId, direction: 'up', replicas: 1, replicasDiff: 1 } }),
    { code: 'PLT_ICC_PERMISSION_DENIED' }
  )
  // Moving an existing row of another application into a granted one
  await assert.rejects(
    scaleEvent.save({ ctx, input: { id: other.id, applicationId: appId } }),
    { code: 'PLT_ICC_PERMISSION_DENIED' }
  )
  await assert.rejects(
    scaleEvent.delete({ ctx, where: { id: { eq: other.id } } }),
    { code: 'PLT_ICC_PERMISSION_DENIED' }
  )
  await assert.rejects(
    scaleEvent.updateMany({ ctx, where: { id: { eq: other.id } }, input: { replicas: 5 } }),
    { code: 'PLT_ICC_PERMISSION_DENIED' }
  )
  await assert.rejects(
    scaleEvent.insert({ ctx, inputs: [{ applicationId: otherAppId, direction: 'up', replicas: 1, replicasDiff: 1 }] }),
    { code: 'PLT_ICC_PERMISSION_DENIED' }
  )

  const own = await scaleEvent.save({
    ctx,
    input: { applicationId: appId, direction: 'up', replicas: 1, replicasDiff: 1 }
  })
  assert.equal(own.applicationId, appId)
  await scaleEvent.delete({ ctx, where: { id: { eq: own.id } } })
})
