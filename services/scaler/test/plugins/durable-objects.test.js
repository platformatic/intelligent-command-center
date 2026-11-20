'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setTimeout: sleep } = require('node:timers/promises')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const durableObjects = require('../../plugins/durable-objects')

const deploymentId = 'deployment-1'
const controller = { id: 'row-1', controllerId: 'objects', namespace: 'default', deploymentId, providerMetadata: { kind: 'Deployment' }, replicas: 3 }

async function listen (t, server) {
  await server.listen({ port: 0 })
  t.after(() => server.close())
  return `http://127.0.0.1:${server.server.address().port}`
}

// The main service, which answers the commands for the pods: answers[podId] is a function of the command, which
// can be async. A pod with none is not connected.
async function startMain (t) {
  const server = fastify()
  const commands = []
  const answers = {}

  server.post('/api/pods/:podId/command', async (req, reply) => {
    const { podId } = req.params
    commands.push([podId, req.body.command, req.body.params])
    const answer = await answers[podId]?.(req.body.command)

    if (!answer) {
      return reply.code(503).send({ message: 'no connection' })
    }

    return { success: true, data: { triggered: true, requestId: 'r', ...answer } }
  })

  // The commands which change something: the pods are also asked for their objects, see listed()
  const changes = () => commands.filter(([, command]) => command !== 'durable-objects-list')
  const listed = () => commands.filter(([, command]) => command === 'durable-objects-list').map(([podId]) => podId).sort()
  const of = command => commands.filter(([, sent]) => sent === `durable-objects-${command}`).map(([podId]) => podId)

  return { url: await listen(t, server), commands, changes, listed, of, answers }
}

// The control plane, with the state the pods of the deployment reported, and the status of its version
async function startControlPlane (t, services, machinesOf) {
  const server = fastify()
  // deployments is the deployment each pod registered with, when it is not the one of the controller, and versions the
  // status of the version of each deployment, when it is not the one in version
  const state = { requests: 0, version: 'active', deployments: {}, versions: {}, delay: 0 }

  server.get('/deployments/:id/application_state', async (req, reply) => {
    state.requests++
    return services ? { state: { services } } : reply.code(404).send({})
  })

  server.get('/versionRegistry/', async req => {
    const status = state.versions[req.query['where.deploymentId.eq']] ?? state.version
    return status ? [{ status }] : []
  })

  // In pages, as the control plane gives them
  server.get('/instances', async req => {
    await sleep(state.delay)
    const offset = Number(req.query.offset ?? 0)
    const instances = machinesOf().filter(machine => state.deployments[machine.id] !== null).map(machine => ({ machineId: machine.id, deploymentId: state.deployments[machine.id] ?? deploymentId, status: 'running' }))
    return instances.slice(offset, offset + Number(req.query.limit ?? 10))
  })

  return { url: await listen(t, server), state, requests: () => state.requests }
}

async function build (t, { services = [{ id: 'objects', type: '@platformatic/lavoratore' }], machines, env = {}, leader = true } = {}) {
  const state = { machines: machines ?? [], failMachinist: false }
  const main = await startMain(t)
  const controlPlane = await startControlPlane(t, services, () => state.machines)
  const app = fastify()

  await app.register(fp(async app => {
    app.decorate('env', {
      PLT_CONTROL_PLANE_URL: controlPlane.url,
      PLT_MAIN_SERVICE_URL: main.url,
      PLT_ICC_SESSION_SECRET: 'secret',
      PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: 300,
      PLT_SCALER_DURABLE_OBJECTS_DRAIN_POLL_MS: 20,
      PLT_SCALER_DURABLE_OBJECTS_VERIFY_DELAY_MS: 50,
      // The rounds over the drained pods are run by the tests
      PLT_SCALER_DURABLE_OBJECTS_RECONCILE_MS: 600000,
      ...env
    })
  }, { name: 'env' }))
  await app.register(fp(async app => {
    app.decorate('machinist', {
      getController: async () => {
        if (state.failMachinist) {
          throw new Error('machinist is down')
        }

        return { machines: state.machines }
      }
    })
  }, { name: 'machinist' }))
  app.decorate('isScalerLeader', () => leader)
  await app.register(durableObjects)
  await app.ready()
  t.after(() => app.close())

  return { app, main, controlPlane, state, tracked: () => [...app.durableObjectsScaleDowns.tracked.keys()].sort() }
}

const machine = (id, minute, status = 'Running', owner = 'objects') => ({ id, status, startTime: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`, controller: { name: owner } })
const pods = () => [machine('a', 1), machine('b', 2), machine('c', 3)]
const resumed = { success: true, result: { resumed: true, applications: {} } }
const drain = status => ({ success: true, result: { status, applications: {} } })
// A pod which resumes and drains at once, and cannot tell its objects
const healthy = command => command === 'durable-objects-list' ? null : (command === 'durable-objects-resume' ? resumed : drain('drained'))

test('an application without Lavoratore is scaled down as it always was', async t => {
  const { app, main, controlPlane } = await build(t, { services: [{ id: 'api', type: '@platformatic/service' }], machines: pods() })

  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.deepStrictEqual(main.commands, [])
  // Asked once, then remembered
  assert.strictEqual(controlPlane.requests(), 1)

  // Neither is one whose pods reported nothing yet, or whose controller has no deployment
  const unknown = await build(t, { services: null, machines: pods() })
  assert.strictEqual(await unknown.app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.strictEqual(await unknown.app.prepareDurableObjectsScaleDown('app', { ...controller, deploymentId: null }, 2), null)
  assert.deepStrictEqual(unknown.main.commands, [])

  // Or when it is turned off
  const off = await build(t, { machines: pods(), env: { PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: 0 } })
  assert.strictEqual(await off.app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.strictEqual(off.controlPlane.requests(), 0)
})

test('the pods are drained before the count is lowered', async t => {
  const { app, main, tracked } = await build(t, { machines: [...pods(), machine('pending', 9, 'Pending')] })
  let polls = 0

  main.answers.c = command => {
    if (command === 'durable-objects-list') {
      return null
    }

    return command === 'durable-objects-resume' ? resumed : drain(++polls < 3 ? 'draining' : 'drained')
  }
  main.answers.b = healthy

  // Four machines for a count of one: the one which did not start goes first, then the two newest which run
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 1)
  assert.deepStrictEqual(prepared.remove, ['c', 'b'])
  assert.deepStrictEqual(prepared.statuses, { c: 'drained', b: 'drained' })

  // One pod is resumed first, which tells that the pods of the deployment can be. Then they are drained, and asked
  // again until they are drained
  assert.deepStrictEqual(main.of('resume'), ['c'])
  assert.deepStrictEqual(main.of('drain').sort(), ['b', 'c', 'c', 'c'])
  assert.deepStrictEqual(main.changes().find(([, command]) => command === 'durable-objects-drain')[2], { wait: false })

  // They are tracked until they are gone or resumed
  assert.deepStrictEqual(tracked(), ['b', 'c'])

  // The pods of the deployment are known to resume: the next scale down does not ask again
  await app.abortDurableObjectsScaleDown(prepared)
  const again = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  assert.deepStrictEqual(again.remove, ['c'])
  assert.deepStrictEqual(main.of('resume'), ['c', 'c', 'b'])
})

test('the pods which hold the fewest objects are chosen', async t => {
  const { app, main } = await build(t, { machines: [...pods(), machine('d', 4)] })
  const objects = { a: 0, b: 7, c: 3 }

  for (const podId of ['a', 'b', 'c']) {
    main.answers[podId] = command => {
      if (command === 'durable-objects-list') {
        return { success: true, result: { total: objects[podId], truncated: objects[podId] > 1, applications: ['objects'], objects: [] } }
      }

      return command === 'durable-objects-resume' ? resumed : drain('drained')
    }
  }

  // d is the newest, and cannot tell how many objects it holds: its watt-extra predates the list
  main.answers.d = command => command === 'durable-objects-list' ? { success: false, error: { message: 'no answer' } } : (command === 'durable-objects-resume' ? resumed : drain('drained'))

  // a holds none and c holds three: they go before b, which holds seven, and d, which cannot tell
  assert.deepStrictEqual((await app.prepareDurableObjectsScaleDown('app', controller, 2)).remove, ['a', 'c'])
  assert.deepStrictEqual(main.listed(), ['a', 'b', 'c', 'd'])
  assert.deepStrictEqual(main.commands.find(([, command]) => command === 'durable-objects-list')[2], { limit: 1 })

  // As many objects in each: the newest first
  objects.a = 3
  assert.deepStrictEqual((await app.prepareDurableObjectsScaleDown('app', controller, 3)).remove, ['c'])

  // An application which lists nothing, i.e. its Lavoratore predates the list, cannot tell either
  main.answers.c = command => command === 'durable-objects-list' ? { success: true, result: { total: 0, truncated: false, applications: [], objects: [], skipped: ['objects'] } } : (command === 'durable-objects-resume' ? resumed : drain('drained'))
  assert.deepStrictEqual((await app.prepareDurableObjectsScaleDown('app', controller, 3)).remove, ['a'])
})

test('only the pods of the controller are asked anything', async t => {
  // Machinist finds the machines by the labels of the controller, which another one can share
  const { app, main } = await build(t, { machines: [machine('a', 1), machine('b', 2), machine('other-1', 8, 'Running', 'canary'), machine('other-2', 9, 'Running', 'canary'), { id: 'orphan', status: 'Running' }] })

  for (const podId of ['a', 'b', 'other-1', 'other-2', 'orphan']) {
    main.answers[podId] = healthy
  }

  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 1)
  assert.deepStrictEqual(prepared.remove, ['b'])
  assert.deepStrictEqual([...new Set(main.commands.map(([podId]) => podId))].sort(), ['a', 'b'])
})

test('each pod is judged by the deployment it registered with', async t => {
  // An in-place rollout: a and b are of the version which is being retired, c and d of the new one, e did not
  // register, and all five are of the same controller
  const machines = [machine('a', 1), machine('b', 2), machine('c', 3), machine('d', 4), machine('e', 5)]
  const { app, main, controlPlane, state, tracked } = await build(t, { machines })
  Object.assign(controlPlane.state.deployments, { a: 'old', b: 'old', e: null })
  controlPlane.state.versions.old = 'draining'

  for (const { id } of machines) {
    main.answers[id] = command => command === 'durable-objects-list' ? { success: true, result: { total: id === 'a' || id === 'b' ? 0 : 5, truncated: false, applications: ['objects'], objects: [] } } : (command === 'durable-objects-resume' ? resumed : drain('drained'))
  }

  // a and b hold no object and would go first: they are the control plane's to drain. Only c and d are asked anything
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 3)
  assert.deepStrictEqual(prepared.remove.sort(), ['c', 'd'])
  assert.deepStrictEqual([...new Set(main.commands.map(([podId]) => podId))].sort(), ['c', 'd'])

  // The version of c is retired while it waits to be checked, the one of d is not: only d is resumed
  await app.settleDurableObjectsScaleDown(prepared, { steered: true, machines: ['c', 'd'] })
  controlPlane.state.deployments.c = 'older'
  app.durableObjectsScaleDowns.tracked.get('c').deploymentId = 'older'
  controlPlane.state.versions.older = 'expired'
  const before = main.of('resume').length
  await sleep(80)
  await app.durableObjectsScaleDowns.reconcile()
  assert.deepStrictEqual(main.of('resume').slice(before), ['d'])
  assert.deepStrictEqual(tracked(), [])
  assert.ok(state.machines.length)
})

test('the time to drain bounds the whole preparation', async t => {
  const { app, main } = await build(t, { machines: pods() })
  main.answers.c = command => command === 'durable-objects-list' ? null : (command === 'durable-objects-resume' ? resumed : drain('draining'))

  // Still draining when the time runs out: the count is lowered, and the pod finishes while it stops
  let started = Date.now()
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  assert.deepStrictEqual(prepared.remove, ['c'])
  assert.deepStrictEqual(prepared.statuses, { c: 'draining' })
  assert.ok(Date.now() - started < 600)
  await app.abortDurableObjectsScaleDown(prepared)

  // No machine to remove: fewer run than the count asked
  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 3), null)

  // Pods which answer nothing, each for longer than the time: they are asked together, and the preparation ends in
  // time, with nothing drained
  const slow = await build(t, { machines: Array.from({ length: 12 }, (_, i) => machine(`slow-${i}`, i)) })

  for (let i = 0; i < 12; i++) {
    slow.main.answers[`slow-${i}`] = async () => { await sleep(1500); return resumed }
  }

  started = Date.now()
  assert.strictEqual(await slow.app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.ok(Date.now() - started < 1200, `the preparation took ${Date.now() - started}ms`)
  assert.deepStrictEqual(slow.main.of('drain'), [])

  // The control plane answers after the time: the preparation gives up, and no pod is asked anything
  const late = await build(t, { machines: pods() })
  late.main.answers.c = healthy
  late.controlPlane.state.delay = 2000
  started = Date.now()
  await assert.rejects(late.app.prepareDurableObjectsScaleDown('app', controller, 2))
  assert.ok(Date.now() - started < 1200, `the preparation took ${Date.now() - started}ms`)
  assert.deepStrictEqual(late.main.commands, [])
})

test('a scale down of more machines than machinist takes, or by another replica than the leader, drains nothing', async t => {
  // From 150 to 40: 110 machines to remove, and machinist takes 100
  const machines = Array.from({ length: 150 }, (_, i) => machine(`pod-${i}`, i % 60))
  const { app, main } = await build(t, { machines, env: { PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: 5000 } })

  for (const { id } of machines) {
    main.answers[id] = healthy
  }

  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 40), null)
  assert.deepStrictEqual(main.commands, [])

  // 100 are within it
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 50)
  assert.strictEqual(prepared.remove.length, 100)

  // The pods which were drained are kept by the leader: another replica asks the pods nothing
  const follower = await build(t, { machines: pods(), leader: false })
  follower.main.answers.c = healthy
  assert.strictEqual(await follower.app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.deepStrictEqual(follower.main.commands, [])
})

test('a pod which cannot be resumed is never drained', async t => {
  // A watt-extra which predates the resume does not answer it
  const { app, main, controlPlane, tracked } = await build(t, { machines: pods() })
  main.answers.c = command => command === 'durable-objects-list' ? null : ({ success: false, error: { message: 'Machine c did not report the result of the command within 5000ms' } })

  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.deepStrictEqual(main.changes(), [['c', 'durable-objects-resume', {}]])
  assert.deepStrictEqual(tracked(), [])

  // Remembered for the deployment: the next scale down asks nothing
  assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  assert.strictEqual(main.changes().length, 1)
  assert.strictEqual(controlPlane.requests(), 1)
})

test('the pods of a version which is being retired are left to the control plane', async t => {
  const { app, main, controlPlane, tracked } = await build(t, { machines: pods() })
  main.answers.c = healthy

  for (const status of ['draining', 'expired']) {
    controlPlane.state.version = status
    assert.strictEqual(await app.prepareDurableObjectsScaleDown('app', controller, 2), null)
  }

  assert.deepStrictEqual(main.commands, [])

  // Without versions ordered by ICC there is nothing to wait for
  controlPlane.state.version = null
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  assert.deepStrictEqual(prepared.remove, ['c'])

  // The version is retired while the pod waits to be checked: the control plane drains it now, and it is not resumed
  await app.settleDurableObjectsScaleDown(prepared, { steered: true, machines: ['c'] })
  controlPlane.state.version = 'draining'
  await sleep(80)
  await app.durableObjectsScaleDowns.reconcile()
  assert.deepStrictEqual(main.of('resume'), ['c'])
  assert.deepStrictEqual(tracked(), [])
})

test('a pod which was sent a drain is resumed unless it is removed, whatever it answered', async t => {
  // c takes the drain, b answers an error, i.e. one of its applications failed after another started draining, and
  // a is not connected when the drain is sent
  const { app, main, state, tracked } = await build(t, { machines: [...pods(), machine('d', 4)] })
  main.answers.d = healthy
  main.answers.c = healthy
  main.answers.b = command => command === 'durable-objects-list' ? null : (command === 'durable-objects-resume' ? resumed : { success: false, error: { message: 'boom' } })

  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 1)
  assert.deepStrictEqual(prepared.statuses, { d: 'drained', c: 'drained', b: 'failed' })
  // Only those which took it are named to the provider, and all three are tracked
  assert.deepStrictEqual(prepared.remove, ['d', 'c'])
  assert.deepStrictEqual(tracked(), ['b', 'c', 'd'])

  // The provider is told to remove d and c. b is resumed at once
  await app.settleDurableObjectsScaleDown(prepared, { steered: true, machines: ['d', 'c'] })
  assert.deepStrictEqual(main.of('resume'), ['d', 'b'])
  assert.deepStrictEqual(tracked(), ['c', 'd'])

  // d is removed, c is not: after a while c is resumed, and nothing is tracked anymore
  state.machines = pods()
  await sleep(80)
  await app.durableObjectsScaleDowns.reconcile()
  assert.deepStrictEqual(main.of('resume'), ['d', 'b', 'c'])
  assert.deepStrictEqual(tracked(), [])
})

test('a drained pod which stays is resumed until it confirms it', async t => {
  const { app, main, state, tracked } = await build(t, { machines: pods() })
  main.answers.c = healthy
  const round = () => app.durableObjectsScaleDowns.reconcile()

  // The provider could not be told, or is a machinist which knows nothing of it: resumed at once
  for (const removal of [{ steered: false, machines: [], reason: 'unsupported-controller' }, undefined]) {
    const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 2)
    const before = main.of('resume').length
    await app.settleDurableObjectsScaleDown(prepared, removal)
    assert.strictEqual(main.of('resume').length, before + 1)
    assert.deepStrictEqual(tracked(), [])
  }

  // The count could not be lowered: resumed. The pod is not connected just then, and machinist fails at the next
  // round: it is asked again until it answers
  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  main.answers.c = null
  await app.abortDurableObjectsScaleDown(prepared)
  assert.deepStrictEqual(tracked(), ['c'])

  state.failMachinist = true
  await round()
  assert.deepStrictEqual(tracked(), ['c'])

  state.failMachinist = false
  await round()
  assert.deepStrictEqual(tracked(), ['c'])

  main.answers.c = healthy
  await round()
  assert.deepStrictEqual(tracked(), [])

  // Told to the provider and removed: never resumed
  const removed = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  const resumes = main.of('resume').length
  await app.settleDurableObjectsScaleDown(removed, { steered: true, machines: ['c'] })
  state.machines = [machine('a', 1), machine('b', 2)]
  await sleep(80)
  await round()
  assert.strictEqual(main.of('resume').length, resumes)
  assert.deepStrictEqual(tracked(), [])
})

test('the rounds over the drained pods do not overlap', async t => {
  const { app, main, tracked } = await build(t, { machines: pods() })
  let release
  const held = new Promise(resolve => { release = resolve })
  let resumes = 0

  main.answers.c = async command => {
    if (command === 'durable-objects-list') {
      return null
    }

    if (command === 'durable-objects-resume' && ++resumes === 2) {
      // The resume of the round, after the one which told that the pod can be resumed
      await held
    }

    return command === 'durable-objects-resume' ? resumed : drain('drained')
  }

  const prepared = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  const aborting = app.abortDurableObjectsScaleDown(prepared)
  await sleep(30)

  // Rounds asked while one runs join it: the pod is sent one resume, not one for each
  const rounds = [app.durableObjectsScaleDowns.reconcile(), app.durableObjectsScaleDowns.reconcile(), app.durableObjectsScaleDowns.reconcile()]
  release()
  await Promise.all([aborting, ...rounds])
  assert.strictEqual(resumes, 2)
  assert.deepStrictEqual(tracked(), [])
})

test('a pod is resumed only by the scale down which drained it last', async t => {
  const { app, main, tracked } = await build(t, { machines: pods() })
  main.answers.c = healthy

  // The first scale down drains c, the provider is told, and c stays: it is to be resumed after a while
  const first = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  await app.settleDurableObjectsScaleDown(first, { steered: true, machines: ['c'] })

  // Before that, a second one drains c again
  const second = await app.prepareDurableObjectsScaleDown('app', controller, 2)
  assert.deepStrictEqual(second.remove, ['c'])
  const resumes = main.of('resume').length

  // The check of the first one comes due: c is the second one's now, and is not resumed under it
  await sleep(80)
  await app.durableObjectsScaleDowns.reconcile()
  assert.strictEqual(main.of('resume').length, resumes)
  assert.deepStrictEqual(tracked(), ['c'])

  // Neither when the first one is aborted late
  await app.abortDurableObjectsScaleDown(first)
  assert.strictEqual(main.of('resume').length, resumes)

  // The second one resumes it
  await app.abortDurableObjectsScaleDown(second)
  assert.strictEqual(main.of('resume').length, resumes + 1)
  assert.deepStrictEqual(tracked(), [])
})

test('a scale down which is superseded stops draining', async t => {
  const { app, main } = await build(t, { machines: pods(), env: { PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: 5000 } })
  main.answers.c = command => command === 'durable-objects-list' ? null : (command === 'durable-objects-resume' ? resumed : drain('draining'))
  let superseded = false

  const preparing = app.prepareDurableObjectsScaleDown('app', controller, 2, () => superseded)
  await sleep(100)
  superseded = true
  const started = Date.now()
  const prepared = await preparing
  assert.ok(Date.now() - started < 500)

  // What it drained is its own to resume
  await app.abortDurableObjectsScaleDown(prepared)
  assert.deepStrictEqual(main.of('resume'), ['c', 'c'])
})
