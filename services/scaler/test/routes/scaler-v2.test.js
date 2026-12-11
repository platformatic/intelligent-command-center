'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const fastify = require('fastify')
const { buildServer, startMachinist } = require('../helper')

function makeServiceSamples (eluValue, heapValue = 100, workerId = 'worker-0') {
  const now = Date.now()
  const base = Math.floor(now / 1000) * 1000
  const eluTuples = []
  const heapTuples = []
  for (let i = 5; i >= 1; i--) {
    const timestamp = base - i * 1000
    eluTuples.push([timestamp, eluValue])
    heapTuples.push([timestamp, heapValue])
  }
  return {
    elu: {
      options: { threshold: 0.75 },
      workers: { [workerId]: { values: eluTuples } }
    },
    heap: {
      options: { threshold: 250 },
      workers: { [workerId]: { values: heapTuples } }
    }
  }
}

test('GET /api/v2/application/:appId/count returns count snapshot', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor

  // Register an instance so getClusterState returns an imageId
  const now = Date.now()
  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  // Seed the count snapshot directly in Valkey
  const expected = {
    now,
    initTimeoutMs: 30000,
    horizonMs: 36000,
    minPods: 1,
    maxPods: 10,
    history: [{ timestamp: now - 60000, count: 1 }],
    prediction: [
      { timestamp: now, count: 1 },
      { timestamp: now + 1000, count: 1 },
      { timestamp: now + 36000, count: 1 }
    ]
  }
  await predictor.store.saveCountSnapshot(
    applicationId, controllerId, deploymentId, expected, 60000
  )

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/count`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.deepStrictEqual(body, expected)
})

test('GET /api/v2/application/:appId/service/:serviceId/metrics returns metric snapshot', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'
  const serviceId = 'svc-a'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor

  const now = Date.now()
  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  // Seed both metric prediction blobs directly
  const eluBlob = {
    now,
    initTimeoutMs: 30000,
    horizonMs: 36000,
    threshold: 0.75,
    trendDirection: 'up',
    prediction: [{ timestamp: now, avg: 0.5 }]
  }
  const heapBlob = {
    now,
    initTimeoutMs: 30000,
    horizonMs: 36000,
    threshold: 250,
    trendDirection: 'horizontal',
    prediction: [{ timestamp: now, avg: 100 }]
  }
  await predictor.store.addService(applicationId, controllerId, deploymentId, serviceId)
  await predictor.store.saveMetricPrediction(applicationId, controllerId, serviceId, deploymentId, 'elu', eluBlob, 60000)
  await predictor.store.saveMetricPrediction(applicationId, controllerId, serviceId, deploymentId, 'heap', heapBlob, 60000)

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/service/${serviceId}/metrics`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.ok(body.elu, 'expected elu in response')
  assert.ok(body.heap, 'expected heap in response')
  assert.strictEqual(body.elu.threshold, 0.75)
  assert.strictEqual(body.heap.threshold, 250)
  assert.strictEqual(body.elu.prediction[0].avg, 0.5)
  // count and sum must not appear in per-service prediction points
  assert.strictEqual(body.elu.prediction[0].count, undefined)
  assert.strictEqual(body.elu.prediction[0].sum, undefined)
})

test('GET /api/v2/application/:appId/service/:serviceId/metrics omits missing metric', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'
  const serviceId = 'svc-a'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor

  const now = Date.now()
  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  // Seed only the ELU blob — heap intentionally missing
  const eluBlob = {
    now,
    initTimeoutMs: 30000,
    horizonMs: 36000,
    threshold: 0.75,
    trendDirection: 'up',
    prediction: [{ timestamp: now, avg: 0.5 }]
  }
  await predictor.store.addService(applicationId, controllerId, deploymentId, serviceId)
  await predictor.store.saveMetricPrediction(applicationId, controllerId, serviceId, deploymentId, 'elu', eluBlob, 60000)

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/service/${serviceId}/metrics`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.ok(body.elu, 'expected elu in response')
  assert.strictEqual('heap' in body, false, 'heap should be absent, not null')
})

test('GET /api/v2/application/:appId/service/:serviceId/metrics returns 404 when no snapshot exists', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/service/svc-missing/metrics`
  })
  assert.strictEqual(res.statusCode, 404)
})

test('GET /api/v2/application/:appId/services returns alive services with current/predicted/threshold', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor

  // Seed the saved services summary directly (the route reads it as-is).
  const expected = [
    {
      id: 'svc-a',
      elu: { current: 0.4, predicted: 0.6, threshold: 0.75, overloaded: false },
      heap: { current: 100, predicted: 130, threshold: 250, overloaded: false }
    },
    {
      id: 'svc-b',
      elu: { current: 0.7, predicted: 0.9, threshold: 0.75, overloaded: true }
    }
  ]
  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    Date.now() - 60000, Date.now() - 60000
  )
  await predictor.store.saveServicesSummary(applicationId, controllerId, deploymentId, expected, 60000)

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/services`
  })
  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(res.json(), expected)
})

test('GET /api/v2/application/:appId/services returns empty array when no alive services', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/services`
  })
  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(res.json(), [])
})

test('GET /api/v2/application/:appId/services/elu returns elu history per service', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor
  const now = Date.now()

  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  await predictor.saveInstanceMetrics({
    applicationId,
    controllerId,
    podId,
    instanceId: 'inst-1',
    imageId: deploymentId,
    services: {
      'svc-b': makeServiceSamples(0.4),
      'svc-a': makeServiceSamples(0.6)
    },
    batchStartedAt: now
  })
  await predictor.checkForPendingBatches(applicationId, controllerId, 1, () => {})

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/services/elu`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.strictEqual(typeof body.now, 'number')
  assert.strictEqual(body.services.length, 2)
  // Alphabetical
  assert.strictEqual(body.services[0].id, 'svc-a')
  assert.strictEqual(body.services[1].id, 'svc-b')
  for (const entry of body.services) {
    assert.ok(entry.history.length > 0)
    for (const point of entry.history) {
      assert.strictEqual(typeof point.timestamp, 'number')
      assert.strictEqual(typeof point.avg, 'number')
      // Debug fields stripped by schema
      assert.strictEqual(point.podsCount, undefined)
      assert.strictEqual(point.stableSum, undefined)
    }
  }
})

test('the RPS routes return the requests per second of the application and its services', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const { predictor, requestsPerSecond } = server.signalScalerExecutor
  const now = Date.now()

  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  await requestsPerSecond.saveRequestCounts({
    applicationId,
    controllerId,
    instanceId: 'inst-1',
    entrypoints: ['svc-a'],
    from: now - 30000,
    to: now,
    requests: { 'svc-a': 300, 'svc-b': 60 }
  })
  await predictor.saveInstanceMetrics({
    applicationId,
    controllerId,
    podId,
    instanceId: 'inst-1',
    imageId: deploymentId,
    services: {
      'svc-b': makeServiceSamples(0.4),
      'svc-a': makeServiceSamples(0.6)
    },
    batchStartedAt: now
  })
  await predictor.checkForPendingBatches(applicationId, controllerId, 1, () => {})
  const { instances } = await predictor.getActiveClusterState(applicationId, controllerId)
  await requestsPerSecond.processRequestCounts(applicationId, controllerId, instances)

  {
    const res = await server.inject({ url: `/api/v2/application/${applicationId}/rps` })
    assert.strictEqual(res.statusCode, 200, res.body)
    const { now: processedAt, entrypoints, history } = res.json()
    assert.strictEqual(typeof processedAt, 'number')
    assert.deepStrictEqual(entrypoints, ['svc-a'])
    assert.strictEqual(history.at(-1).rps, 10)
  }

  {
    const res = await server.inject({ url: `/api/v2/application/${applicationId}/services/rps` })
    assert.strictEqual(res.statusCode, 200, res.body)
    const { services } = res.json()
    const serviceA = services.find(({ id }) => id === 'svc-a')
    const serviceB = services.find(({ id }) => id === 'svc-b')
    assert.strictEqual(services.length, 2)
    assert.strictEqual(serviceA.history.at(-1).rps, 10)
    assert.strictEqual(serviceB.history.at(-1).rps, 2)
  }

  {
    const res = await server.inject({ url: `/api/v2/application/${applicationId}/service/svc-b/rps` })
    assert.strictEqual(res.statusCode, 200, res.body)
    const { history } = res.json()
    assert.strictEqual(history.at(-1).rps, 2)
  }

  {
    const res = await server.inject({ url: `/api/v2/application/${applicationId}/service/unknown/rps` })
    assert.strictEqual(res.statusCode, 404)
  }

  {
    const res = await server.inject({
      method: 'GET',
      url: `/api/v2/application/${applicationId}/services`
    })
    assert.strictEqual(res.statusCode, 200)
    const [serviceA] = res.json()
    assert.deepStrictEqual(serviceA.rps, { current: 10 })
  }

  {
    const res = await server.inject({
      method: 'GET',
      url: `/api/v2/application/${applicationId}/service/svc-a/metrics`
    })
    assert.strictEqual(res.statusCode, 200)
    assert.deepStrictEqual(Object.keys(res.json()).sort(), ['elu', 'heap'])
  }
})

test('the RPS routes return 404 when no data', async (t) => {
  const applicationId = randomUUID()
  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(() => server.close())
  await startMachinist(t, {
    getPodController: () => ({ name: 'controller-id', kind: 'Controller', apiVersion: 'v1', replicas: 1 }),
    setPodController: () => {}
  })
  await server.inject({
    method: 'POST',
    url: '/controllers',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ applicationId, deploymentId: randomUUID(), namespace: 'platformatic', machineId: 'pod-id' })
  })

  for (const path of ['rps', 'services/rps', 'service/svc-a/rps']) {
    const res = await server.inject({ url: `/api/v2/application/${applicationId}/${path}` })
    assert.strictEqual(res.statusCode, 404, path)
  }
})

test('GET /api/v2/application/:appId/services/elu returns 404 when no data', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/services/elu`
  })
  assert.strictEqual(res.statusCode, 404)
})

test('GET /api/v2/application/:appId/service/:serviceId/instances/metrics returns per-pod aligned series', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-1'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor
  const now = Date.now()

  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    now - 60000, now - 60000
  )

  await predictor.saveInstanceMetrics({
    applicationId,
    controllerId,
    podId,
    instanceId: 'inst-1',
    imageId: deploymentId,
    services: { 'svc-a': makeServiceSamples(0.5, 100) },
    batchStartedAt: now
  })

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/service/svc-a/instances/metrics`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.ok(Array.isArray(body))
  const pod = body.find(p => p.podId === podId)
  assert.ok(pod, `expected pod ${podId} in response`)
  assert.strictEqual(typeof pod.startedAt, 'number')
  assert.strictEqual(typeof pod.overloaded, 'boolean')
  assert.ok(pod.elu.history.length > 0)
  assert.ok(pod.heap.history.length > 0)
  for (const point of pod.elu.history) {
    assert.strictEqual(typeof point.timestamp, 'number')
    assert.strictEqual(typeof point.value, 'number')
  }
})

test('GET /api/v2/application/:appId/service/:serviceId/instances/metrics returns 404 when no instances', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/service/svc-a/instances/metrics`
  })
  assert.strictEqual(res.statusCode, 404)
})

test('GET /api/v2/application/:appId/pods/health tells the health of each service of each pod', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const predictor = server.signalScalerExecutor.predictor
  const now = Date.now()
  const startedAt = now - 60000

  await predictor.registerInstance(
    applicationId, controllerId, deploymentId, podId, 'inst-1',
    startedAt, startedAt
  )

  // makeServiceSamples uses thresholds: elu=0.75, heap=250 (saved to store automatically).
  // svc-cool: below both thresholds; svc-hot-elu: ELU above; svc-hot-heap: heap above.
  await predictor.saveInstanceMetrics({
    applicationId,
    controllerId,
    podId,
    instanceId: 'inst-1',
    imageId: deploymentId,
    services: {
      'svc-cool': makeServiceSamples(0.4, 100),
      'svc-hot-elu': makeServiceSamples(0.9, 100),
      'svc-hot-heap': makeServiceSamples(0.4, 400)
    },
    batchStartedAt: now
  })

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/pods/health`
  })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.strictEqual(body.servicesCount, 3)
  assert.deepStrictEqual(body.pods[podId], {
    startedAt,
    healthyByServiceId: {
      'svc-cool': true,
      'svc-hot-elu': false,
      'svc-hot-heap': false
    }
  })
})

test('GET /api/v2/application/:appId/pods/health returns empty pods when no instances', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/pods/health`
  })
  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(res.json(), { servicesCount: 0, pods: {} })
})

test('GET /api/v2/application/:appId/count returns 404 when no snapshot exists', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const controllerId = 'controller-id'
  const namespace = 'platformatic'
  const podId = 'pod-id'

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(async () => {
    await server.close()
  })

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      kind: 'Controller',
      apiVersion: 'v1',
      replicas: 1
    }),
    setPodController: () => {}
  })

  {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: '/controllers',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
    })
    assert.strictEqual(statusCode, 200)
  }

  const res = await server.inject({
    method: 'GET',
    url: `/api/v2/application/${applicationId}/count`
  })
  assert.strictEqual(res.statusCode, 404)
})

test('v2 dashboard resolves selected versions to their controllers without changing the active default', async (t) => {
  const applicationId = randomUUID()
  const activeDeploymentId = randomUUID()
  const drainingDeploymentId = randomUUID()
  const aliasDeploymentId = randomUUID()
  const versions = {
    active: { versionLabel: 'active', deploymentId: activeDeploymentId, status: 'active' },
    draining: { versionLabel: 'draining', deploymentId: drainingDeploymentId, status: 'draining' },
    alias: { versionLabel: 'alias', deploymentId: aliasDeploymentId, status: 'draining' },
    unready: { versionLabel: 'unready', deploymentId: randomUUID(), status: 'pending-apply' }
  }
  const controlPlane = fastify()
  controlPlane.get(`/applications/${applicationId}/versions`, async () => ({ versions: Object.values(versions) }))
  controlPlane.get(`/applications/${applicationId}/versions/:versionLabel`, async (req, reply) => {
    if (req.params.versionLabel === 'broken') return reply.code(500).send({ error: 'unavailable' })
    const version = versions[req.params.versionLabel]
    if (!version) return reply.code(404).send({ error: 'not found' })
    return { version }
  })
  await controlPlane.listen({ port: 0 })
  t.after(() => controlPlane.close())

  const address = controlPlane.server.address()
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_CONTROL_PLANE_URL: `http://127.0.0.1:${address.port}`
  })
  t.after(() => server.close())

  for (const [deploymentId, controllerId] of [
    [activeDeploymentId, 'controller-active'],
    [drainingDeploymentId, 'controller-draining'],
    [aliasDeploymentId, 'controller-draining']
  ]) {
    await server.platformatic.entities.controller.save({
      input: {
        applicationId,
        deploymentId,
        controllerId,
        namespace: 'platformatic',
        providerMetadata: { kind: 'Deployment', apiVersion: 'apps/v1' },
        replicas: 1
      }
    })
  }

  const predictor = server.signalScalerExecutor.predictor
  const now = Date.now()
  for (const [controllerId, deploymentId, count] of [
    ['controller-active', activeDeploymentId, 2],
    ['controller-draining', drainingDeploymentId, 4]
  ]) {
    await predictor.registerInstance(applicationId, controllerId, deploymentId, `pod-${count}`, `inst-${count}`, now, now)
    await predictor.store.saveCountSnapshot(applicationId, controllerId, deploymentId, {
      now,
      initTimeoutMs: 1000,
      horizonMs: 2000,
      minPods: 1,
      maxPods: 10,
      history: [{ timestamp: now, count }],
      prediction: [{ timestamp: now, count }]
    }, 60000)
  }

  const base = `/api/v2/application/${applicationId}`
  for (const [suffix, expected] of [
    ['', 2],
    ['?versionLabel=active', 2],
    ['?versionLabel=draining', 4],
    ['?versionLabel=alias', 4]
  ]) {
    const res = await server.inject({ method: 'GET', url: `${base}/count${suffix}` })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.json().history[0].count, expected)
  }

  const missing = await server.inject({ method: 'GET', url: `${base}/count?versionLabel=missing` })
  assert.strictEqual(missing.statusCode, 404)
  const unready = await server.inject({ method: 'GET', url: `${base}/count?versionLabel=unready` })
  assert.strictEqual(unready.statusCode, 404)
  const broken = await server.inject({ method: 'GET', url: `${base}/count?versionLabel=broken` })
  assert.strictEqual(broken.statusCode, 502)
})
