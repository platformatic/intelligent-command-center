'use strict'

const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')
const {
  buildServer,
  generateMachineHeaders,
  startMachinist
} = require('../helper')

test('POST /signals processes signals but writes no scaling side effects when PLT_SCALER_SCALING_DISABLED is set', async (t) => {
  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-disabled-v2'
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
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SCALING_DISABLED: true
  })

  // Mock as leader so signals scheduling fires
  server.isScalerLeader = () => true

  t.after(async () => {
    await server.close()
  })

  // Mock instance + controller lookups so processSignals can route the signal.
  // We deliberately do NOT hit POST /controllers — that route creates a
  // "controller registered" scaleEvent as a side effect, which would defeat
  // the "no scaleEvents" assertion below.
  server.getInstanceByMachineId = async (pid) => {
    if (pid === podId) {
      return { applicationId, deploymentId, podId, namespace, status: 'running' }
    }
    return null
  }
  server.getControllerByDeploymentId = async (appId, depId) => {
    if (appId === applicationId && depId === deploymentId) {
      return { id: randomUUID(), applicationId, controllerId, deploymentId, namespace, replicas: 3, scalingDisabled: false }
    }
    return null
  }

  await server.signalScalerExecutor.initialize()

  const now = Date.now()

  const response = await server.inject({
    method: 'POST',
    url: '/signals',
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(podId, namespace)
    },
    body: JSON.stringify({
      applicationId,
      runtimeId,
      signals: {
        main: {
          elu: {
            options: { threshold: 0.75 },
            workers: {
              'worker-1': {
                values: [
                  [now - 2000, 0.9],
                  [now - 1000, 0.95],
                  [now, 0.99]
                ]
              }
            }
          },
          heap: {
            options: { threshold: 250, heapTotal: 500 },
            workers: {
              'worker-1': {
                values: [
                  [now - 2000, 300],
                  [now - 1000, 350],
                  [now, 400]
                ]
              }
            }
          }
        }
      },
      batchStartedAt: now - 2000
    })
  })

  // Signals are accepted (route no longer short-circuits) but produce no
  // scaling action, no DB writes for scaleEvents, and no alerts in DB.
  assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.body)
  assert.deepStrictEqual(body, { alerts: [] })

  // No alert entities saved to database
  const alertEntities = await server.platformatic.entities.alert.find({
    where: { applicationId: { eq: applicationId } }
  })
  assert.strictEqual(alertEntities.length, 0)

  // No scale events created
  const scaleEvents = await server.platformatic.entities.scaleEvent.find({
    where: { applicationId: { eq: applicationId } }
  })
  assert.strictEqual(scaleEvents.length, 0)
})
