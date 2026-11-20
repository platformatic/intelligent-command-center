'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const fastify = require('fastify')
const { buildServer, startMachinist } = require('../helper')

const applicationId = '123e4567-e89b-12d3-a456-426614174000'
const deploymentId = '123e4567-e89b-12d3-a456-426614174001'

async function listen (t, server) {
  await server.listen({ port: 0 })
  t.after(() => server.close())
  return `http://127.0.0.1:${server.server.address().port}`
}

// The main service and the control plane of an application whose pods run Lavoratore, or not
async function startIcc (t, { lavoratore = true } = {}) {
  const main = fastify({ keepAliveTimeout: 1 })
  const controlPlane = fastify({ keepAliveTimeout: 1 })
  const commands = []
  const answers = {}

  main.post('/api/pods/:podId/command', async (req, reply) => {
    // The pods are also asked for their objects: none can tell here, so the newest go first
    if (req.body.command === 'durable-objects-list') {
      return reply.code(503).send({ message: 'no connection' })
    }

    commands.push([req.params.podId, req.body.command])
    const answer = answers[req.params.podId]?.(req.body.command)
    return answer ? { success: true, data: { triggered: true, ...answer } } : reply.code(503).send({ message: 'no connection' })
  })

  controlPlane.get('/deployments/:id/application_state', async () => {
    return { state: { services: [{ id: 'main', type: lavoratore ? '@platformatic/lavoratore' : '@platformatic/service' }] } }
  })

  controlPlane.get('/versionRegistry/', async () => [{ status: 'active' }])

  // Every pod registered with the deployment of the controller
  controlPlane.get('/instances', async () => ['a', 'b', 'c', 'd', 'e'].map(machineId => ({ machineId, deploymentId, status: 'running' })))

  return {
    commands,
    answers,
    env: {
      PLT_MAIN_SERVICE_URL: await listen(t, main),
      PLT_CONTROL_PLANE_URL: await listen(t, controlPlane),
      PLT_ICC_SESSION_SECRET: 'secret',
      PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: 300,
      PLT_SCALER_DURABLE_OBJECTS_DRAIN_POLL_MS: 20,
      PLT_SCALER_DURABLE_OBJECTS_VERIFY_DELAY_MS: 50,
      PLT_SCALER_DURABLE_OBJECTS_RECONCILE_MS: 30
    }
  }
}

const machine = (id, minute) => ({ id, status: 'Running', startTime: `2026-01-01T00:0${minute}:00.000Z`, controller: { name: 'test-controller' } })
const pod = { resume: { success: true, result: { resumed: true } }, drained: { success: true, result: { status: 'drained' } } }
const healthy = command => command === 'durable-objects-resume' ? pod.resume : pod.drained

async function setup (t, { icc, removal, machines = [machine('a', 1), machine('b', 2), machine('c', 3)], failScale = false, replicas = 3 }) {
  const scales = []
  const state = { machines }

  await startMachinist(t, {
    getController: name => ({ name, replicas: state.machines.length, labels: {}, providerMetadata: {}, machines: state.machines }),
    setPodController: scale => {
      if (failScale) {
        throw new Error('the controller changed')
      }

      scales.push(scale)
    },
    removal
  })

  const server = await buildServer(t, icc.env)
  t.after(() => server.close())
  // The pods are drained by the leader only
  server.isScalerLeader = () => true

  const controller = await server.platformatic.entities.controller.save({
    input: {
      applicationId,
      deploymentId,
      controllerId: 'test-controller',
      namespace: 'test-namespace',
      providerMetadata: { kind: 'Deployment', apiVersion: 'apps/v1' },
      replicas
    }
  })

  return { server, scales, state, controller }
}

const resumes = icc => icc.commands.filter(([, command]) => command === 'durable-objects-resume').map(([podId]) => podId)

// A pod is resumed by the next round over the drained pods, which nobody waits for: waits until as many commands were
// sent, or a second passed
async function sent (icc, count) {
  for (let i = 0; i < 100 && icc.commands.length < count; i++) {
    await sleep(10)
  }

  return icc.commands
}

test('a scale down drains the pods to remove, and names them to the provider', async t => {
  const icc = await startIcc(t)
  icc.answers.c = healthy
  const { server, scales, state } = await setup(t, { icc, removal: remove => ({ steered: true, machines: remove }) })

  const { scaleEvent } = await server.updateControllerReplicas(applicationId, 2, 'Low utilization')
  assert.strictEqual(scaleEvent.direction, 'down')
  assert.strictEqual((await server.getApplicationController(applicationId)).replicas, 2)

  // The newest pod: resumed, to tell that it can be, drained, then named
  assert.deepStrictEqual(icc.commands, [['c', 'durable-objects-resume'], ['c', 'durable-objects-drain']])
  assert.deepStrictEqual(scales.map(scale => [scale.replicas, scale.remove]), [[2, ['c']]])

  // The provider removed it: it is not resumed
  state.machines = [machine('a', 1), machine('b', 2)]
  await sleep(150)
  assert.deepStrictEqual(resumes(icc), ['c'])

  // A scale up names no machine, and asks the pods nothing
  await server.updateControllerReplicas(applicationId, 3, 'High utilization')
  assert.deepStrictEqual(scales.at(-1).remove, undefined)
  assert.strictEqual(icc.commands.length, 2)
})

test('a drained pod is resumed when the provider did not remove it', async t => {
  // Told to remove c, the provider removed another one
  const icc = await startIcc(t)
  icc.answers.c = healthy
  const { server } = await setup(t, { icc, removal: remove => ({ steered: true, machines: remove }) })

  await server.updateControllerReplicas(applicationId, 2)
  assert.deepStrictEqual(resumes(icc), ['c'])
  await sleep(150)
  assert.deepStrictEqual(resumes(icc), ['c', 'c'])
})

test('a drained pod is resumed at once when the provider cannot be told which one to remove', async t => {
  // A machinist which knows nothing of the machines to remove
  const icc = await startIcc(t)
  icc.answers.c = healthy
  const { server, scales } = await setup(t, { icc })

  await server.updateControllerReplicas(applicationId, 2)
  assert.deepStrictEqual(scales.map(scale => scale.replicas), [2])
  assert.deepStrictEqual(await sent(icc, 3), [['c', 'durable-objects-resume'], ['c', 'durable-objects-drain'], ['c', 'durable-objects-resume']])
})

test('a drained pod is resumed when the count cannot be lowered', async t => {
  const icc = await startIcc(t)
  icc.answers.c = healthy
  const { server } = await setup(t, { icc, failScale: true })

  await assert.rejects(server.updateControllerReplicas(applicationId, 2))
  assert.strictEqual((await server.getApplicationController(applicationId)).replicas, 3)
  assert.deepStrictEqual(await sent(icc, 3), [['c', 'durable-objects-resume'], ['c', 'durable-objects-drain'], ['c', 'durable-objects-resume']])
})

test('an application without Durable Objects is scaled down as it always was', async t => {
  const plain = await startIcc(t, { lavoratore: false })
  const first = await setup(t, { icc: plain, removal: remove => ({ steered: true, machines: remove }) })

  await first.server.updateControllerReplicas(applicationId, 2)
  assert.deepStrictEqual(first.scales.map(scale => [scale.replicas, scale.remove]), [[2, undefined]])
  assert.deepStrictEqual(plain.commands, [])
})

test('a newer decision supersedes a scale down which is still draining', async t => {
  const icc = await startIcc(t)
  // c never finishes draining within the time of the test
  icc.answers.c = command => command === 'durable-objects-resume' ? pod.resume : { success: true, result: { status: 'draining' } }
  const { server, scales } = await setup(t, { icc, removal: remove => ({ steered: true, machines: remove }) })

  // The count is being lowered to two, and waits for c to drain, when a minimum of five comes
  const down = server.updateControllerReplicas(applicationId, 2, 'Low utilization')
  await sleep(100)
  const up = await server.updateControllerReplicas(applicationId, 5, 'Minimum raised')

  // The scale down stopped: it wrote nothing, to the provider or to ICC, and resumed the pod it was draining
  assert.strictEqual(await down, undefined)
  assert.strictEqual(up.scaleEvent.direction, 'up')
  assert.deepStrictEqual(scales.map(scale => scale.replicas), [5])
  assert.strictEqual((await server.getApplicationController(applicationId)).replicas, 5)
  assert.deepStrictEqual((await sent(icc, 3)).at(-1), ['c', 'durable-objects-resume'])

  const events = await server.platformatic.entities.scaleEvent.find({})
  assert.deepStrictEqual(events.map(event => event.direction), ['up'])
})

test('a newer scale down runs after the one in progress stopped', async t => {
  const icc = await startIcc(t)
  let draining = true
  icc.answers.c = command => command === 'durable-objects-resume' ? pod.resume : { success: true, result: { status: draining ? 'draining' : 'drained' } }
  icc.answers.b = healthy
  const { server, scales } = await setup(t, { icc, removal: remove => ({ steered: true, machines: remove }) })

  const first = server.updateControllerReplicas(applicationId, 2)
  await sleep(100)
  // The newer one comes while c still drains for the first one, and c is drained for it a moment later
  const asking = server.updateControllerReplicas(applicationId, 1)
  await sleep(50)
  draining = false
  const second = await asking

  assert.strictEqual(await first, undefined)
  assert.ok(second.scaleEvent)
  // One request to the provider, for the newer count, naming the two pods to remove
  assert.deepStrictEqual(scales.map(scale => [scale.replicas, [...scale.remove].sort()]), [[1, ['b', 'c']]])
  assert.strictEqual((await server.getApplicationController(applicationId)).replicas, 1)
})

test('a decision to keep the count stops a scale down which is still draining', async t => {
  const icc = await startIcc(t)
  icc.answers.c = command => command === 'durable-objects-resume' ? pod.resume : { success: true, result: { status: 'draining' } }
  const { server, scales } = await setup(t, { icc, removal: remove => ({ steered: true, machines: remove }) })

  // The count is being lowered from three to two when three is asked again
  const down = server.updateControllerReplicas(applicationId, 2)
  await sleep(100)
  assert.strictEqual(await server.updateControllerReplicas(applicationId, 3), undefined)

  assert.strictEqual(await down, undefined)
  assert.deepStrictEqual(scales, [])
  assert.strictEqual((await server.getApplicationController(applicationId)).replicas, 3)
  assert.deepStrictEqual((await sent(icc, 3)).at(-1), ['c', 'durable-objects-resume'])
})
