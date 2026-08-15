'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { startMetrics, startPrometheusK8s, startPrometheusVersionRPS, getControlPlane } = require('./helper')

test('k8s metrics per infrastructure', async (t) => {
  const envOverride = { PLT_METRICS_PROMETHEUS_URL: 'http://localhost:4005/prometheus' }
  await startPrometheusK8s(t, null, '/prometheus/')
  const server = await startMetrics(t, null, envOverride)
  const res = await server.inject({
    method: 'GET',
    url: '/kubernetes/infra'
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()
  const expected = {
    cpu: 3.14159,
    memory: 1.721122686,
    totalMemory: 2.721122686
  }
  assert.deepEqual(metrics, expected)
})

test('k8s metrics per application', async (t) => {
  const applicationId = 'test-application-id'
  const controlPlane = getControlPlane(applicationId)

  await startPrometheusK8s(t, applicationId)
  const server = await startMetrics(t, controlPlane)
  const res = await server.inject({
    method: 'GET',
    url: `/kubernetes/apps/${applicationId}`
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()

  const expected = {
    cpu: {
      cpuAllAppsUsage: 50,
      cpuAllAppsUsageButApp: 10,
      cpuAppUsage: 40
    },
    memory: {
      avgMemoryAppUsage: 1.721122686,
      memoryAllAppsUsage: 1.721122686,
      memoryAllAppsUsageButApp: 3.721122686,
      memoryAppUsage: 3.721122686,
      totalMemory: 2.721122686
    },
    pods: {
      pods: 3,
      podsAll: 5
    },
    requests: {
      latency: 120
    },
    elu: {
      eluApp: 0
    }
  }
  assert.deepEqual(metrics, expected)
})

test('requests per second per application', async (t) => {
  const applicationId = 'test-application-id'
  const controlPlane = getControlPlane(applicationId)

  await startPrometheusK8s(t, applicationId)
  const server = await startMetrics(t, controlPlane)
  const res = await server.inject({
    method: 'GET',
    url: `/kubernetes/apps/${applicationId}/rps`
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()

  const expected = {
    rps: 50.11
  }
  assert.deepEqual(metrics, expected)
})

test('the legacy kubernetes endpoint still selects by workload instance', async (t) => {
  // Its contract predates per-version routing: `:instance` is the Kubernetes
  // workload, not a version label, and applicationId is optional. Existing
  // callers must keep working unchanged.
  await startPrometheusVersionRPS(t, 'app-id', 'my-app-v1', 42.5, '/', 'workload')
  const server = await startMetrics(t)
  const res = await server.inject({
    method: 'GET',
    url: '/kubernetes/instances/my-app-v1/rps?window=30m&applicationId=app-id'
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()
  assert.deepEqual(metrics, { rps: 42.5 })
})

test('request per second for a version with no traffic', async (t) => {
  await startPrometheusVersionRPS(t, 'app-id', 'my-app-v1', 0, '/', 'workload')
  const server = await startMetrics(t)
  const res = await server.inject({
    method: 'GET',
    url: '/kubernetes/instances/my-app-v1/rps?window=30m&applicationId=app-id'
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()
  assert.deepEqual(metrics, { rps: 0 })
})

test('request per second for a version with custom window', async (t) => {
  await startPrometheusVersionRPS(t, 'app-id', 'my-app-v2', 10.5, '/', 'workload')
  const server = await startMetrics(t)
  const res = await server.inject({
    method: 'GET',
    url: '/kubernetes/instances/my-app-v2/rps?window=24h&applicationId=app-id'
  })
  assert.equal(res.statusCode, 200)
  const metrics = res.json()
  assert.deepEqual(metrics, { rps: 10.5 })
})

test('the version RPS endpoint joins the workload on Kubernetes', async (t) => {
  // The regression that motivated this test: filtering on the watt-extra
  // `deploymentVersion` label on Kubernetes returns no series for any app on
  // watt-extra < 1.16.0. An empty result reads as 0 rps, and two zero reads
  // expire a draining version while it is still serving pinned requests.
  await startPrometheusVersionRPS(t, 'app-id', 'my-app-v1', 7.5, '/', 'workload')
  const controlPlane = {
    getApplicationVersions: async () => ({
      versions: [{ versionLabel: 'v1', controllerName: 'my-app-v1' }]
    })
  }
  const server = await startMetrics(t, controlPlane, { PLT_MACHINIST_PROVIDER: 'k8s' })

  const res = await server.inject({
    method: 'GET',
    url: '/versions/v1/rps?window=30m&applicationId=app-id'
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { rps: 7.5 })
})

test('the version RPS endpoint uses the deploymentVersion label on ECS', async (t) => {
  // No kube-state-metrics to join against, so the application must report its
  // own version. The label is the only selector available there.
  await startPrometheusVersionRPS(t, 'app-id', 'v1', 3.25, '/', 'label')
  const server = await startMetrics(t, {}, { PLT_MACHINIST_PROVIDER: 'ecs' })

  const res = await server.inject({
    method: 'GET',
    url: '/versions/v1/rps?window=30m&applicationId=app-id'
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { rps: 3.25 })
})

test('the legacy kubernetes endpoint works with its original request shape', async (t) => {
  // No applicationId, which is how callers predating per-version routing call it.
  // This used to build `{, callerTelemetryId=""}`: rejected by Prometheus, and
  // the error reads back as 0 rps rather than as a failure.
  await startPrometheusVersionRPS(t, null, 'my-app-v1', 5.5, '/', 'workload')
  const server = await startMetrics(t)

  const res = await server.inject({
    method: 'GET',
    url: '/kubernetes/instances/my-app-v1/rps?window=30m'
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { rps: 5.5 })
})
