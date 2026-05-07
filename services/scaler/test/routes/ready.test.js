'use strict'

const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const {
  buildServer,
  generateMachineHeaders,
  startMachinist
} = require('../helper')

test('POST /ready should register instance with v2 algorithm', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const namespace = 'platformatic'
  const controllerId = 'test-controller'
  const runtimeId = randomUUID()

  await startMachinist(t, {
    getPodController: () => ({
      name: controllerId,
      namespace,
      kind: 'Deployment',
      apiVersion: 'apps/v1',
      replicas: 3
    })
  })

  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2'
  })

  t.after(async () => {
    await server.close()
  })

  await server.inject({
    method: 'POST',
    url: '/controllers',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      applicationId,
      deploymentId,
      namespace,
      machineId: podId
    })
  })

  server.getInstanceByMachineId = async (pid, ns) => {
    if (pid === podId) {
      return { applicationId, deploymentId, podId, namespace, status: 'running' }
    }
    return null
  }

  await server.signalScalerExecutor.initialize()

  const response = await server.inject({
    method: 'POST',
    url: '/ready',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({
      applicationId,
      runtimeId,
      timestamp: Date.now()
    })
  })

  assert.strictEqual(response.statusCode, 200)

  const body = JSON.parse(response.body)
  assert.strictEqual(body.success, true)
})

test('POST /ready should reject when algorithm version is not v2', async (t) => {
  const podId = 'test-pod-1'
  const namespace = 'platformatic'

  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v1'
  })

  t.after(async () => {
    await server.close()
  })

  const response = await server.inject({
    method: 'POST',
    url: '/ready',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({
      applicationId: randomUUID(),
      runtimeId: randomUUID(),
      timestamp: Date.now()
    })
  })

  assert.strictEqual(response.statusCode, 400)

  const body = JSON.parse(response.body)
  assert.ok(body.error)
  assert.ok(body.error.includes('only available with algorithm version v2'))
})

test('POST /ready should require k8s context', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2'
  })

  t.after(async () => {
    await server.close()
  })

  const response = await server.inject({
    method: 'POST',
    url: '/ready',
    headers: {
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      applicationId: randomUUID(),
      runtimeId: randomUUID(),
      timestamp: Date.now()
    })
  })

  assert.strictEqual(response.statusCode, 500)

  const body = JSON.parse(response.body)
  assert.ok(body.message)
  assert.ok(body.message.includes('Missing machine context'))
})

test('POST /ready should validate required fields', async (t) => {
  const podId = 'test-pod-1'
  const namespace = 'platformatic'

  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2'
  })

  t.after(async () => {
    await server.close()
  })

  const response = await server.inject({
    method: 'POST',
    url: '/ready',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({
      applicationId: randomUUID()
      // Missing runtimeId and timestamp
    })
  })

  assert.strictEqual(response.statusCode, 400)

  const body = JSON.parse(response.body)
  assert.ok(body.message)
})
