'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fastify = require('fastify')
const formBody = require('@fastify/formbody')
const { startMetrics } = require('./helper')

const appId = '11111111-1111-4111-8111-111111111111'
const otherAppId = '22222222-2222-4222-8222-222222222222'

const viewer = { id: 'u1', role: 'user', grants: { all: null, apps: { [appId]: 'viewer' } } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }
const allViewer = { id: 'u4', role: 'user', grants: { all: 'viewer', apps: {} } }
const superAdmin = { id: 'u5', role: 'super-admin', grants: { all: null, apps: {} } }

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

// Answers every query with one sample and records the queries it received.
async function startRecordingPrometheus (t) {
  const queries = []
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  prometheus.post('/api/v1/query', async (req) => {
    queries.push(req.body.query)
    return {
      status: 'success',
      data: { resultType: 'vector', result: [{ metric: {}, value: [1721122686.143, '1'] }] }
    }
  })
  prometheus.post('/api/v1/query_range', async (req) => {
    queries.push(req.body.query)
    return {
      status: 'success',
      data: { resultType: 'matrix', result: [{ metric: {}, values: [[1721122686.143, '1']] }] }
    }
  })

  await prometheus.listen({ port: 4005 })
  return queries
}

function controlPlaneWithInstances (instances) {
  return {
    getInstances: async (query) => {
      const result = []
      for (const instance of instances) {
        if (instance.machineId === query['where.machineId.eq'] &&
          instance.applicationId === query['where.applicationId.eq']) {
          result.push(instance)
        }
      }
      return result
    }
  }
}

test('app routes require app:read on :appId', async (t) => {
  await startRecordingPrometheus(t)
  const server = await startMetrics(t)

  const urls = [
    `/apps/${appId}/jobs`,
    `/cache/apps/${appId}`,
    `/kubernetes/apps/${appId}/rps`,
    `/apps/${appId}/threads`
  ]
  for (const url of urls) {
    const allowed = await server.inject({ method: 'GET', url, headers: asUser(viewer) })
    assert.equal(allowed.statusCode, 200, url)

    const denied = await server.inject({ method: 'GET', url, headers: asUser(none) })
    assert.equal(denied.statusCode, 403, url)
    assert.equal(denied.json().code, 'PLT_ICC_PERMISSION_DENIED')

    const internal = await server.inject({ method: 'GET', url })
    assert.equal(internal.statusCode, 200, url)
  }

  const other = await server.inject({ method: 'GET', url: `/apps/${otherAppId}/jobs`, headers: asUser(viewer) })
  assert.equal(other.statusCode, 403)
})

test('pod routes reject a pod of another application', async (t) => {
  await startRecordingPrometheus(t)
  const controlPlane = controlPlaneWithInstances([
    { machineId: 'pod-a', applicationId: appId },
    { machineId: 'pod-b', applicationId: otherAppId }
  ])
  const server = await startMetrics(t, controlPlane)

  const own = await server.inject({ method: 'GET', url: `/apps/${appId}/pods/pod-a/mem`, headers: asUser(viewer) })
  assert.equal(own.statusCode, 200)

  const foreign = await server.inject({ method: 'GET', url: `/apps/${appId}/pods/pod-b/mem`, headers: asUser(viewer) })
  assert.equal(foreign.statusCode, 403)

  const foreignCpu = await server.inject({ method: 'GET', url: `/apps/${appId}/pods/pod-b/cpu`, headers: asUser(viewer) })
  assert.equal(foreignCpu.statusCode, 403)

  const internal = await server.inject({ method: 'GET', url: `/apps/${appId}/pods/pod-b/mem` })
  assert.equal(internal.statusCode, 200)
})

test('GET /cache is narrowed to the readable applications', async (t) => {
  const queries = await startRecordingPrometheus(t)
  const server = await startMetrics(t)

  let res = await server.inject({ method: 'GET', url: '/cache', headers: asUser(viewer) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().length, 1)
  assert.equal(queries.length, 2)
  for (const query of queries) {
    assert.ok(query.includes(`applicationId=~"${appId}"`), query)
  }

  queries.length = 0
  res = await server.inject({ method: 'GET', url: '/cache', headers: asUser(none) })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), [])
  assert.equal(queries.length, 0)

  res = await server.inject({ method: 'GET', url: '/cache', headers: asUser(allViewer) })
  assert.equal(res.statusCode, 200)
  for (const query of queries) {
    assert.ok(!query.includes('applicationId'), query)
  }
})

test('GET /jobs/:jobId is narrowed to the readable applications', async (t) => {
  const queries = await startRecordingPrometheus(t)
  const server = await startMetrics(t)

  let res = await server.inject({ method: 'GET', url: '/jobs/job-1', headers: asUser(viewer) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().sentMessages, 1)
  for (const query of queries) {
    assert.ok(query.includes(`applicationId=~"${appId}"`), query)
  }

  queries.length = 0
  res = await server.inject({ method: 'GET', url: '/jobs/job-1', headers: asUser(none) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().sentMessages, 0)
  assert.equal(queries.length, 0)

  res = await server.inject({ method: 'GET', url: '/jobs/job-1' })
  assert.equal(res.statusCode, 200)
  for (const query of queries) {
    assert.ok(!query.includes('applicationId'), query)
  }
})

test('cluster-wide routes need read access to every application', async (t) => {
  await startRecordingPrometheus(t)
  const server = await startMetrics(t)

  const requests = [
    { method: 'GET', url: '/kubernetes/infra' },
    { method: 'GET', url: '/kubernetes/instances/workload/rps?window=2m' },
    { method: 'POST', url: '/services', body: { applications: [{ id: appId, name: 'a' }] } }
  ]
  for (const req of requests) {
    const denied = await server.inject({ ...req, headers: asUser(viewer) })
    assert.equal(denied.statusCode, 403, req.url)

    for (const user of [allViewer, superAdmin]) {
      const allowed = await server.inject({ ...req, headers: asUser(user) })
      assert.equal(allowed.statusCode, 200, req.url)
    }

    const internal = await server.inject(req)
    assert.equal(internal.statusCode, 200, req.url)
  }
})

test('application-scoped query routes require app:read', async (t) => {
  await startRecordingPrometheus(t)
  const server = await startMetrics(t, {
    getApplicationVersions: async () => ({ versions: [] })
  }, { PLT_MACHINIST_PROVIDER: 'ecs' })

  let res = await server.inject({
    method: 'GET',
    url: `/kubernetes/instances/workload/rps?window=2m&applicationId=${appId}`,
    headers: asUser(viewer)
  })
  assert.equal(res.statusCode, 200)

  res = await server.inject({
    method: 'GET',
    url: `/kubernetes/instances/workload/rps?window=2m&applicationId=${otherAppId}`,
    headers: asUser(viewer)
  })
  assert.equal(res.statusCode, 403)

  res = await server.inject({
    method: 'GET',
    url: `/versions/v1/rps?window=2m&applicationId=${otherAppId}`,
    headers: asUser(viewer)
  })
  assert.equal(res.statusCode, 403)

  const body = {
    applications: [
      { applicationId: appId, services: [{ serviceId: 's1' }] },
      { applicationId: otherAppId, services: [{ serviceId: 's1' }] }
    ]
  }
  res = await server.inject({ method: 'POST', url: '/services/metrics', body, headers: asUser(viewer) })
  assert.equal(res.statusCode, 403)

  res = await server.inject({
    method: 'POST',
    url: '/services/metrics',
    body: { applications: [body.applications[0]] },
    headers: asUser(viewer)
  })
  assert.equal(res.statusCode, 200)

  res = await server.inject({ method: 'POST', url: '/services/metrics', body })
  assert.equal(res.statusCode, 200)
})
