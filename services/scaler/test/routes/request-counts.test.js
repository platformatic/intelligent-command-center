'use strict'

const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const { buildServer, generateMachineHeaders, startMachinist } = require('../helper')

const podId = 'test-pod-1'
const namespace = 'platformatic'
const controllerId = 'test-controller'

function buildRequestCounts (applicationId, runtimeId) {
  const now = Date.now()
  return {
    applicationId,
    runtimeId,
    entrypoints: ['gateway', 'service-1'],
    from: now - 30000,
    to: now,
    requests: [
      { serviceId: 'gateway', workerId: 0, requests: 2000 },
      { serviceId: 'gateway', workerId: 1, requests: 1615 },
      { serviceId: 'service-1', workerId: 0, requests: 1910 }
    ]
  }
}

async function startScaler (t, applicationId) {
  const deploymentId = randomUUID()

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      namespace,
      kind: 'Deployment',
      apiVersion: 'apps/v1',
      replicas: 3
    })
  })

  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(() => server.close())

  await server.inject({
    method: 'POST',
    url: '/controllers',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ applicationId, deploymentId, namespace, machineId: podId })
  })

  server.getInstanceByMachineId = async (machineId) => {
    if (machineId !== podId) return null
    return { applicationId, deploymentId, podId, namespace, status: 'running' }
  }

  return server
}

test('POST /request-counts should save the request counts of the pod', async (t) => {
  const applicationId = randomUUID()
  const runtimeId = randomUUID()
  const server = await startScaler(t, applicationId)

  const requestCounts = buildRequestCounts(applicationId, runtimeId)
  const response = await server.inject({
    method: 'POST',
    url: '/request-counts',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify(requestCounts)
  })

  assert.strictEqual(response.statusCode, 200, response.body)
  assert.deepStrictEqual(response.json(), { success: true })

  const { store } = server.signalScalerExecutor.requestsPerSecond
  // The workers summed per service, over the 30s of the request counts; the application receives its entrypoints'
  const instanceRpsSpans = await store.getInstanceRpsSpans(applicationId, controllerId, runtimeId)
  assert.deepStrictEqual(instanceRpsSpans, [{
    from: requestCounts.from,
    to: requestCounts.to,
    rps: (3615 + 1910) / 30,
    rpsByServiceId: { gateway: 3615 / 30, 'service-1': 1910 / 30 }
  }])
  assert.deepStrictEqual(await store.getEntrypoints(applicationId), ['gateway', 'service-1'])
})

test('POST /request-counts should reject when algorithm version is not v2', async (t) => {
  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v1' })
  t.after(() => server.close())

  const response = await server.inject({
    method: 'POST',
    url: '/request-counts',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify(buildRequestCounts(randomUUID(), randomUUID()))
  })

  assert.strictEqual(response.statusCode, 400)
  assert.ok(response.json().error.includes('only available with algorithm version v2'))
})

test('POST /request-counts should validate the request body', async (t) => {
  const server = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  t.after(() => server.close())

  const requestCounts = buildRequestCounts(randomUUID(), randomUUID())
  const response = await server.inject({
    method: 'POST',
    url: '/request-counts',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({ ...requestCounts, requests: [{ serviceId: 'gateway', workerId: 0, requests: 'many' }] })
  })

  assert.strictEqual(response.statusCode, 400)
})

test('POST /request-counts should reject request counts that do not end after they start', async (t) => {
  const applicationId = randomUUID()
  const server = await startScaler(t, applicationId)

  const requestCounts = buildRequestCounts(applicationId, randomUUID())
  const response = await server.inject({
    method: 'POST',
    url: '/request-counts',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({ ...requestCounts, to: requestCounts.from })
  })

  assert.strictEqual(response.statusCode, 400, response.body)
  assert.strictEqual(response.json().code, 'PLT_SCALER_INVALID_REQUEST_COUNTS_RANGE')
})
