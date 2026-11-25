'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const {
  startControlPlane,
  startActivities,
  startMetrics,
  startMachinist,
  startMainService,
  startCompliance,
  startScaler,
  generateMachineHeaders
} = require('./helper')

async function initInstance (t, machinistOpts) {
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)
  await startMachinist(t, {
    getMachineDetails: () => ({ image: imageId }),
    ...machinistOpts
  })

  const controlPlane = await startControlPlane(t)

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName: 'test-app' }
  })

  assert.strictEqual(statusCode, 200, body)
  return { machineId, response: JSON.parse(body) }
}

test('should return the ports routed to the machine', async (t) => {
  const requestedMachines = []
  const { machineId, response } = await initInstance(t, {
    getMachinePorts: (machineId) => {
      requestedMachines.push(machineId)
      return [{ port: 80, targetPort: 3042 }, { port: null, targetPort: 9090 }]
    }
  })

  assert.deepStrictEqual(response.ports, [{ port: 80, targetPort: 3042 }, { port: null, targetPort: 9090 }])
  assert.deepStrictEqual(requestedMachines, [machineId])
})

test('should init the instance without ports when machinist cannot return them', async (t) => {
  const { response } = await initInstance(t, {})

  assert.strictEqual(response.ports, undefined)
  assert.strictEqual(response.applicationName, 'test-app')
})
