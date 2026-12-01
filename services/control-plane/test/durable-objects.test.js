'use strict'

const { setTimeout } = require('node:timers/promises')
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createServer } = require('node:http')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const versionRegistryPlugin = require('../plugins/version-registry')
const versionCleanupPlugin = require('../plugins/version-cleanup')
const skewPolicyPlugin = require('../plugins/skew-policy')
const actuationPolicyPlugin = require('../plugins/actuation-policy')
const drainingCheckerPlugin = require('../plugins/draining-checker')
const durableObjectsPlugin = require('../plugins/durable-objects')

// A main service which answers the commands sent to the pods: answers[podId] is
// the answer of the pod ({ success, result } or { success: false, error }), a
// function returning it, or 'offline' for a pod without a connection
async function startMockMain (t) {
  const main = fastify({ logger: false })
  const commands = []
  const answers = {}

  main.post('/api/pods/:podId/command', async (req, reply) => {
    const { podId } = req.params
    commands.push({ podId, ...req.body })
    const answer = typeof answers[podId] === 'function' ? answers[podId](req.body) : answers[podId]

    if (answer === 'offline' || answer === undefined) {
      return reply.code(503).send({ message: `No active connection for machine ${podId}` })
    }

    return { success: true, message: 'ok', data: { triggered: true, requestId: 'r', ...answer } }
  })

  await main.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => main.close())
  return { url: `http://127.0.0.1:${main.server.address().port}`, commands, answers }
}

function filterRows (store, where) {
  return store.filter(row => {
    for (const [key, condition] of Object.entries(where)) {
      if (condition.eq !== undefined && row[key] !== condition.eq) return false
      if (condition.neq !== undefined && row[key] === condition.neq) return false
      if (condition.in !== undefined && !condition.in.includes(row[key])) return false
    }
    return true
  })
}

// The state the first pod of each deployment reported: the types of its applications
const lavoratoreState = { services: [{ id: 'front', type: '@platformatic/service' }, { id: 'objects', type: '@platformatic/lavoratore' }] }
const plainState = { services: [{ id: 'api', type: '@platformatic/service' }] }

// The metrics service, answering the traffic of each version from a map the tests change
function createMockMetricsServer (rpsMap) {
  return createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const match = url.pathname.match(/^\/versions\/([^/]+)\/rps$/)

    if (match) {
      const rps = rpsMap[`${url.searchParams.get('applicationId')}:${decodeURIComponent(match[1])}`] ?? 0
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ rps }))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
}

async function startMockMetrics (t, rps) {
  const server = createMockMetricsServer(rps)
  await new Promise(resolve => server.listen(0, resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

function buildApp (opts = {}) {
  const app = fastify({ logger: false })
  const store = []
  const instances = opts.instances ?? []
  const audits = []
  const notifications = []
  const policyStore = opts.policyStore || []
  const pods = opts.pods || {}
  // Pods whose deployment label could not be set
  const unlabelled = new Set(opts.unlabelled ?? [])

  // Every pod registered with the deployment of its workload and is connected, unless the test says otherwise
  for (const [controller, ids] of Object.entries(pods)) {
    for (const id of ids) {
      if (!instances.some(instance => instance.machineId === id)) {
        instances.push({ id: `i-${id}`, machineId: id, deploymentId: controller.endsWith('v2') ? 'dep-2' : 'dep-1', namespace: 'platformatic', status: 'running' })
      }
    }
  }
  // deploymentId -> the state of its applications, null for a deployment whose pods reported nothing yet
  const deployments = opts.deployments ?? { 'dep-1': lavoratoreState, 'dep-2': lavoratoreState }
  let idCounter = 0
  const leaderCallbacks = []
  const generations = new Map()
  const approvals = new Map()

  // The SQL version-registry issues: the lock, the two counters and the routing snapshot
  const query = async (q) => {
    const text = (q?.strings ?? []).join(' ')
    const values = q?.values ?? []
    const appLabel = values[0]

    if (text.includes('pg_advisory_xact_lock')) return []

    if (text.includes('approval_generations')) {
      approvals.set(appLabel, (approvals.get(appLabel) ?? 0) + 1)
      return [{ generation: approvals.get(appLabel) }]
    }

    if (text.includes('routing_generations') && text.includes('INSERT')) {
      generations.set(appLabel, (generations.get(appLabel) ?? 0) + 1)
      return []
    }

    const statuses = values[values.length - 1]
    const generation = generations.get(appLabel) ?? null
    const rows = store
      .filter(row => row.appLabel === appLabel && (statuses ?? []).includes(row.status))
      .map(row => ({ ...row, routingGeneration: generation }))
    return rows.length > 0 ? rows : [{ versionLabel: null, routingGeneration: generation }]
  }

  function entity (rows, prefix) {
    return {
      find: async ({ where = {} }) => filterRows(rows, where),
      save: async ({ input }) => {
        if (input.id) {
          const idx = rows.findIndex(r => r.id === input.id)
          if (idx !== -1) {
            rows[idx] = { ...rows[idx], ...input }
            return rows[idx]
          }
        }
        const row = { id: `${prefix}${++idCounter}`, createdAt: new Date().toISOString(), ...input }
        rows.push(row)
        return row
      }
    }
  }

  app.register(fp(async (app) => {
    app.decorate('env', {
      PLT_FEATURE_SKEW_PROTECTION: 'true',
      PLT_SKEW_HTTP_GRACE_PERIOD_MS: opts.httpGracePeriodMs ?? 0,
      PLT_SKEW_HTTP_MAX_ALIVE_MS: opts.httpMaxAliveMs ?? 999999999,
      PLT_SKEW_WORKFLOW_GRACE_PERIOD_MS: 0,
      PLT_SKEW_WORKFLOW_MAX_ALIVE_MS: 999999999,
      PLT_SKEW_CHECK_INTERVAL_MS: opts.checkIntervalMs ?? 50,
      PLT_SKEW_TRAFFIC_WINDOW_MS: opts.trafficWindowMs ?? 0,
      PLT_SKEW_COOKIE_MAX_AGE: 43200,
      PLT_SKEW_AUTO_CLEANUP: false,
      PLT_METRICS_URL: opts.metricsUrl ?? '',
      PLT_SCALER_URL: 'http://localhost:0',
      PLT_MAIN_SERVICE_URL: opts.mainUrl,
      PLT_ICC_SESSION_SECRET: 'secret'
    })
  }, { name: 'env' }))

  app.decorate('emitUpdate', async () => {})
  app.decorate('recordVersionAudit', async (record) => { audits.push(record) })
  app.decorate('sendNotification', async (notification) => { notifications.push(notification) })

  app.register(fp(async (app) => {
    app.decorate('onBecomeLeader', fn => { leaderCallbacks.push(fn) })
    app.decorate('onLoseLeadership', () => {})
  }, { name: 'leader', dependencies: ['env'] }))

  app.register(fp(async (app) => {
    app.decorate('platformatic', {
      db: { tx: async (fn) => fn({ query }), query },
      sql: (strings, ...values) => ({ strings: [...strings], values }),
      entities: {
        versionRegistry: entity(store, 'v'),
        instance: entity(instances, 'i'),
        deployment: { save: async ({ input }) => input },
        skewProtectionPolicy: entity(policyStore, 'p'),
        applicationState: {
          find: async ({ where }) => {
            const id = where.id.eq
            const state = deployments[id.replace(/^state-/, '')]
            return state ? [{ id, state: JSON.stringify(state) }] : []
          }
        }
      }
    })
  }, { name: 'platformatic' }))

  app.register(fp(async (app) => {
    app.decorate('getApplicationById', async (applicationId) => ({ id: applicationId }))
    app.decorate('getDeploymentById', async (deploymentId) => ({ id: deploymentId, applicationStateId: deployments[deploymentId] ? `state-${deploymentId}` : null }))
  }, { name: 'applications', dependencies: ['platformatic'] }))

  app.register(fp(async (app) => {
    app.decorate('machinist', {
      listGateways: async () => [{ metadata: { name: 'platformatic' } }],
      applyHTTPRoute: async (namespace, httpRoute) => httpRoute,
      // The pods which exist, found by the deployment ICC labelled them with at registration: never by the instance
      // label, which an external deployment names as it likes, and which these workloads do not carry at all
      getMachines: async (namespace, labels) => {
        assert.deepEqual(Object.keys(labels), ['platformatic.dev/deployment-id'])
        const existing = Object.values(pods).flat()
        return instances
          .filter(instance => instance.deploymentId === labels['platformatic.dev/deployment-id'] && existing.includes(instance.machineId) && !unlabelled.has(instance.machineId))
          .map(instance => ({ id: instance.machineId, status: 'running', ready: true }))
      },
      updateControllerReplicas: async (controllerId, namespace, replicas) => ({ name: controllerId, replicas, labels: {} }),
      deleteDeployment: async () => ({ status: 'Success' }),
      deleteService: async () => ({ status: 'Success' })
    })
  }, { name: 'machinist', dependencies: ['env'] }))

  app.register(fp(async (app) => {
    app.decorate('applyHTTPRoute', async () => ({}))
  }, { name: 'gateway', dependencies: ['env', 'machinist'] }))

  app.register(actuationPolicyPlugin)
  app.register(skewPolicyPlugin)
  app.register(versionRegistryPlugin)
  app.register(versionCleanupPlugin)
  app.register(durableObjectsPlugin)
  app.register(drainingCheckerPlugin)

  app.addHook('onReady', async () => {
    if (app.disableScaling) {
      app.disableScaling = async () => ({ success: true })
    }
  })

  return {
    app,
    store,
    instances,
    audits,
    notifications,
    triggerLeader: async () => {
      for (const fn of leaderCallbacks) {
        await fn()
      }
    }
  }
}

const mockCtx = { logger: { info () {}, warn () {}, error () {}, debug () {} } }

const baseOpts = {
  applicationId: 'app-1',
  deploymentId: 'dep-1',
  appLabel: 'my-app',
  versionLabel: 'v1',
  controllerName: 'my-app-v1',
  serviceName: 'my-app-v1-svc',
  servicePort: 3042,
  namespace: 'platformatic',
  pathPrefix: '/my-app',
  hostname: null
}

const promoted = (generation, status = 'applied') => ({ success: true, result: { promoted: true, applications: { objects: { promoted: true, status, generation, admission: 1 } } } })
const refused = (generation, status) => ({ success: true, result: { promoted: false, applications: { objects: { promoted: false, status, generation, admission: null } } } })
const drain = (status, extra = {}) => ({ success: true, result: { status, applications: { objects: { status, ...extra } } } })

test('a version takes an approval generation when it becomes active, and the pods running Durable Objects are promoted until they acknowledge it', async (t) => {
  const main = await startMockMain(t)
  const instances = [
    { id: 'i-a', machineId: 'pod-a', deploymentId: 'dep-1', namespace: 'platformatic', status: 'running' },
    { id: 'i-b', machineId: 'pod-b', deploymentId: 'dep-1', namespace: 'platformatic', status: 'running' }
  ]
  const workload = ['pod-a', 'pod-b']
  const { app, store, audits } = buildApp({ mainUrl: main.url, pods: { 'my-app-v1': workload }, instances })
  await app.ready()
  t.after(() => app.close())

  // pod-b has not adopted the catalog yet: its promotion is refused
  main.answers['pod-a'] = promoted(1)
  main.answers['pod-b'] = refused(1, 'unadopted')

  await app.registerVersion(baseOpts, mockCtx)
  assert.equal(store[0].status, 'active')
  assert.equal(store[0].approvalGeneration, 1)

  // Delivered to both pods once the activation committed, acknowledged by one
  assert.deepEqual(main.commands.map(c => [c.podId, c.command, c.params]), [
    ['pod-a', 'durable-objects-promote', { generation: 1 }],
    ['pod-b', 'durable-objects-promote', { generation: 1 }]
  ])
  assert.equal(instances[0].promotedGeneration, 1)
  assert.equal(instances[1].promotedGeneration, undefined)

  // The reconciliation sends it again to the pod which did not acknowledge, only
  main.answers['pod-b'] = promoted(1, 'duplicate')
  const results = await app.reconcileDurableObjectsPromotions()
  assert.deepEqual(results[store[0].id], { delivered: true, generation: 1, pods: { 'pod-b': 'promoted' } })
  assert.equal(main.commands.length, 3)
  assert.equal(instances[1].promotedGeneration, 1)

  // Nothing left to deliver
  assert.deepEqual((await app.reconcileDurableObjectsPromotions())[store[0].id], { delivered: true, generation: 1, pods: {} })
  assert.equal(main.commands.length, 3)

  // A pod which cannot be reached is retried later
  instances.push({ id: 'i-c', machineId: 'pod-c', deploymentId: 'dep-1', namespace: 'platformatic', status: 'running' })
  workload.push('pod-c')
  main.answers['pod-c'] = 'offline'
  assert.deepEqual((await app.reconcileDurableObjectsPromotions())[store[0].id].pods, { 'pod-c': 'unreachable' })

  // A success which names no application is not an acknowledgement: the pod reached none of them
  main.answers['pod-c'] = { success: true, result: { promoted: true, applications: {} } }
  assert.deepEqual((await app.reconcileDurableObjectsPromotions())[store[0].id].pods, { 'pod-c': 'unanswered' })
  assert.equal(instances[2].promotedGeneration, undefined)

  // Applications skipped for having nothing to promote are an answer
  main.answers['pod-c'] = { success: true, result: { promoted: true, applications: {}, skipped: ['objects'] } }
  assert.equal(await app.reconcileDurableObjectsPod(instances[2], mockCtx), 'promoted')
  assert.equal(instances[2].promotedGeneration, 1)

  // A pod of the same workload registered with another deployment (another version sharing the controller, or the
  // previous image of an in-place rollout) receives nothing
  workload.push('pod-x')
  instances.push({ id: 'i-x', machineId: 'pod-x', deploymentId: 'dep-other', namespace: 'platformatic', status: 'running' })
  main.answers['pod-x'] = promoted(1)
  const before = main.commands.length
  await app.reconcileDurableObjectsPromotions()
  assert.equal(main.commands.length, before)
  assert.equal(await app.reconcileDurableObjectsPod(instances.find(instance => instance.id === 'i-x'), mockCtx), null)

  // The registration tells the pods of the version they are not staged; a deployment without a version says nothing
  assert.deepEqual(await app.deploymentContext({ id: 'dep-1' }), { version: { staged: false } })
  assert.equal(await app.deploymentContext({ id: 'dep-x' }), null)
  assert.equal(audits.filter(a => a.event === 'durable-objects-drain').length, 0)
})

test('a version whose pods run no Durable Objects takes a generation but receives no command', async (t) => {
  const main = await startMockMain(t)
  const instances = [{ id: 'i-a', machineId: 'pod-a', deploymentId: 'dep-1', namespace: 'platformatic', status: 'running' }]
  const metricsUrl = await startMockMetrics(t, { 'app-1:v1': 0 })
  const { app, store, triggerLeader } = buildApp({ mainUrl: main.url, metricsUrl, pods: { 'my-app-v1': ['pod-a'], 'my-app-v2': ['pod-b'] }, instances, deployments: { 'dep-1': plainState, 'dep-2': null }, checkIntervalMs: 30 })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  assert.equal(store[0].approvalGeneration, 1)
  assert.equal(await app.deploymentHasDurableObjects('dep-1'), false)
  assert.equal(await app.deploymentHasDurableObjects('dep-2'), false)
  assert.deepEqual(await app.deploymentContext({ id: 'dep-1' }), { version: { staged: false } })
  assert.deepEqual(await app.reconcileDurableObjectsPromotions(), { [store[0].id]: { delivered: false, pods: {} } })
  assert.equal(await app.reconcileDurableObjectsPod(instances[0], mockCtx), null)

  // Demoted and torn down by its traffic policy alone, as before
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  assert.equal(store[0].status, 'draining')
  store[0].drainedAt = new Date(Date.now() - 1000).toISOString()
  await triggerLeader()
  await setTimeout(150)
  assert.equal(store[0].status, 'expired')
  assert.equal(main.commands.length, 0)
})

test('a staged version is registered so, and its approval delivers the next generation', async (t) => {
  const main = await startMockMain(t)
  const instances = [{ id: 'i-a', machineId: 'pod-a', deploymentId: 'dep-1', namespace: 'platformatic', status: 'running' }]
  const { app, store } = buildApp({
    mainUrl: main.url,
    pods: { 'my-app-v1': ['pod-a'], 'my-app-v2': ['pod-b'] },
    instances,
    policyStore: [{ id: 'p-1', applicationId: 'app-1', requiresApproval: true, enabled: true }]
  })
  await app.ready()
  t.after(() => app.close())

  main.answers['pod-a'] = promoted(1)
  main.answers['pod-b'] = promoted(2)

  await app.registerVersion(baseOpts, mockCtx)
  assert.equal(store[0].status, 'staged')
  assert.equal(store[0].approvalGeneration, undefined)
  assert.deepEqual(await app.deploymentContext({ id: 'dep-1' }), { version: { staged: true } })
  assert.equal(main.commands.length, 0)

  // Approved: the first version takes the generation 1
  await app.approveVersion('my-app', 'v1', mockCtx)
  assert.equal(store[0].status, 'active')
  assert.equal(store[0].approvalGeneration, 1)
  assert.deepEqual(await app.deploymentContext({ id: 'dep-1' }), { version: { staged: false } })

  // A second version is staged, then approved: generation 2, and v1 drains
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  assert.equal(store[1].status, 'staged')
  assert.deepEqual(await app.deploymentContext({ id: 'dep-2' }), { version: { staged: true } })
  await app.approveVersion('my-app', 'v2', mockCtx)
  assert.equal(store[1].approvalGeneration, 2)
  assert.equal(store[0].status, 'draining')
  // v1 was promoted at 1, v2 at 2, and the demotion of v1 started its drain
  assert.deepEqual(main.commands.map(c => [c.podId, c.command, c.params.generation ?? null]), [
    ['pod-a', 'durable-objects-promote', 1],
    ['pod-b', 'durable-objects-promote', 2],
    ['pod-a', 'durable-objects-drain', 2]
  ])

  // A pod of the draining version which connects again is not promoted
  assert.equal(await app.reconcileDurableObjectsPod({ machineId: 'pod-a', deploymentId: 'dep-1' }, mockCtx), null)
})

test('a draining version with Durable Objects is drained from its demotion, and torn down once its policy agrees and every pod answered drained', async (t) => {
  const main = await startMockMain(t)
  const rps = { 'app-1:v1': 5 }
  const metricsUrl = await startMockMetrics(t, rps)
  const { app, store, audits, instances, triggerLeader } = buildApp({
    mainUrl: main.url,
    metricsUrl,
    pods: { 'my-app-v1': ['pod-a', 'pod-b'], 'my-app-v2': ['pod-c'] },
    // pod-a lost its deployment label: it is still found while it is connected
    unlabelled: ['pod-a'],
    checkIntervalMs: 30
  })
  await app.ready()
  t.after(() => app.close())

  main.answers['pod-a'] = promoted(1)
  main.answers['pod-b'] = promoted(1)
  main.answers['pod-c'] = promoted(2)
  await app.registerVersion(baseOpts, mockCtx)

  // The pods answer the drain which the demotion starts: with wait false, at once
  main.answers['pod-a'] = command => command.command === 'durable-objects-drain' ? drain('draining') : promoted(1)
  main.answers['pod-b'] = command => command.command === 'durable-objects-drain' ? drain('draining') : promoted(1)
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  assert.equal(store[0].status, 'draining')
  const drains = main.commands.filter(c => c.command === 'durable-objects-drain')
  assert.deepEqual(drains.map(c => [c.podId, c.params]).sort(), [['pod-a', { wait: false, generation: 2 }], ['pod-b', { wait: false, generation: 2 }]])
  assert.equal(store[0].drainStatus.status, 'draining')

  // Drained, but the version still has traffic: it stays
  main.answers['pod-a'] = drain('drained', { moved: 3 })
  main.answers['pod-b'] = drain('drained', { moved: 2 })
  await triggerLeader()
  await setTimeout(100)
  assert.equal(store[0].status, 'draining')
  assert.equal(store[0].drainStatus.status, 'drained')

  // No traffic, but one pod is draining again (a replacement pod): it stays, with the progress recorded
  rps['app-1:v1'] = 0
  main.answers['pod-b'] = drain('draining')
  await setTimeout(100)
  assert.equal(store[0].status, 'draining')
  assert.equal(store[0].drainStatus.status, 'draining')
  assert.deepEqual(Object.keys(store[0].drainStatus.pods).sort(), ['pod-a', 'pod-b'])

  // Blocked: still alive, recorded once per change
  main.answers['pod-b'] = drain('blocked', { blocked: 2, namespaces: ['ns1'] })
  await setTimeout(80)
  assert.equal(store[0].status, 'draining')
  assert.equal(store[0].drainStatus.status, 'blocked')
  assert.deepEqual(store[0].drainStatus.pods['pod-b'].applications.objects, { status: 'blocked', blocked: 2, namespaces: ['ns1'] })
  const recorded = audits.filter(a => a.event === 'durable-objects-drain').length
  await setTimeout(80)
  assert.equal(audits.filter(a => a.event === 'durable-objects-drain').length, recorded)

  // A pod which lost its connection still exists and can own objects: it counts as unreachable, and the version stays
  main.answers['pod-b'] = 'offline'
  instances.find(instance => instance.machineId === 'pod-b').status = 'stopped'
  await setTimeout(100)
  assert.equal(store[0].status, 'draining')
  assert.equal(store[0].drainStatus.pods['pod-b'].status, 'unreachable')
  instances.find(instance => instance.machineId === 'pod-b').status = 'running'

  // Drained and idle: expired by its traffic policy
  main.answers['pod-b'] = drain('drained', { moved: 2 })
  await setTimeout(150)
  assert.equal(store[0].status, 'expired')
  assert.ok(audits.some(a => a.event === 'expired' && a.reason === 'traffic-zero'), JSON.stringify(audits.map(a => [a.event, a.reason])))
  assert.equal(audits.filter(a => a.event === 'forced').length, 0)
  assert.ok(main.commands.every(c => c.podId !== 'pod-c' || c.command === 'durable-objects-promote'), 'the pods of the active version were not asked to drain')
})

test('past max-alive a draining version with Durable Objects is reported as overdue, not expired, and a manual expiry is recorded as forced', async (t) => {
  const main = await startMockMain(t)
  const metricsUrl = await startMockMetrics(t, { 'app-1:v1': 0 })
  const { app, store, audits, notifications, triggerLeader } = buildApp({
    mainUrl: main.url,
    metricsUrl,
    pods: { 'my-app-v1': ['pod-a'], 'my-app-v2': ['pod-b'] },
    checkIntervalMs: 30,
    httpMaxAliveMs: 1
  })
  await app.ready()
  t.after(() => app.close())

  main.answers['pod-a'] = command => command.command === 'durable-objects-drain' ? drain('blocked', { blocked: 1, namespaces: ['ns1'] }) : promoted(1)
  main.answers['pod-b'] = promoted(2)
  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  store[0].drainedAt = new Date(Date.now() - 1000).toISOString()

  await triggerLeader()
  await setTimeout(120)

  assert.equal(store[0].status, 'draining')
  assert.ok(store[0].overdueAt, 'the version is not marked overdue')
  assert.equal(audits.filter(a => a.event === 'overdue').length, 1)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].level, 'critical')
  assert.match(notifications[0].message, /pod-a: blocked/)

  // Still draining, reported once
  await setTimeout(100)
  assert.equal(store[0].status, 'draining')
  assert.equal(notifications.length, 1)

  // The manual expiry is the forced path: recorded with the last drain, then torn down
  const result = await app.expireAndCleanup(store[0], { ...mockCtx, reason: 'manual' })
  assert.equal(result.expired, true)
  const forced = audits.find(a => a.event === 'forced')
  assert.equal(forced.reason, 'manual')
  assert.equal(forced.detail.pods['pod-a'].status, 'blocked')
})

test('in advise mode the version is drained too, and the recommendation to expire waits for its Durable Objects', async (t) => {
  const main = await startMockMain(t)
  const policyStore = []
  const { app, store, audits, notifications, triggerLeader } = buildApp({
    mainUrl: main.url,
    pods: { 'my-app-v1': ['pod-a'], 'my-app-v2': ['pod-b'] },
    checkIntervalMs: 30,
    policyStore
  })
  await app.ready()
  t.after(() => app.close())

  main.answers['pod-a'] = command => command.command === 'durable-objects-drain' ? drain('draining') : promoted(1)
  main.answers['pod-b'] = promoted(2)
  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  assert.equal(store[0].status, 'draining')

  // The application moves to advise once both versions exist: ICC changes nothing in the cluster from now on
  policyStore.push({ id: 'adv', applicationId: 'app-1', enabled: true, mode: 'advise', requiresApproval: false, httpGracePeriodMs: null, httpMaxAliveMs: null, workflowGracePeriodMs: null, workflowMaxAliveMs: null, maxAgeS: null, maxVersions: null, cookieName: null, autoCleanup: null })
  store[0].drainedAt = new Date(Date.now() - 1000).toISOString()
  const before = main.commands.filter(c => c.command === 'durable-objects-drain').length

  // Still draining: the pods are asked, and nothing is recommended
  await triggerLeader()
  await setTimeout(100)
  assert.ok(main.commands.filter(c => c.command === 'durable-objects-drain').length > before, 'the version was not asked to drain')
  assert.equal(store[0].drainStatus.status, 'draining')
  assert.equal(audits.filter(a => a.event === 'recommendation').length, 0)

  // Drained: recommended once, and never expired by ICC
  main.answers['pod-a'] = drain('drained', { moved: 4 })
  await setTimeout(120)
  assert.equal(audits.filter(a => a.event === 'recommendation').length, 1)
  assert.equal(store[0].status, 'draining')
  assert.equal(notifications.length, 0)
})

test('in advise mode an undrained version past max-alive is reported as overdue, not recommended', async (t) => {
  const main = await startMockMain(t)
  const { app, store, audits, notifications, triggerLeader } = buildApp({
    mainUrl: main.url,
    pods: { 'my-app-v1': ['pod-a'], 'my-app-v2': ['pod-b'] },
    checkIntervalMs: 30,
    httpMaxAliveMs: 1,
    policyStore: [{ id: 'adv', applicationId: 'app-1', enabled: true, mode: 'advise', requiresApproval: false, httpGracePeriodMs: null, httpMaxAliveMs: null, workflowGracePeriodMs: null, workflowMaxAliveMs: null, maxAgeS: null, maxVersions: null, cookieName: null, autoCleanup: null }]
  })
  await app.ready()
  t.after(() => app.close())

  // In advise mode a version becomes active when ICC confirms it, as it does once it observed the customer's change
  main.answers['pod-a'] = command => command.command === 'durable-objects-drain' ? drain('blocked', { blocked: 2 }) : promoted(1)
  main.answers['pod-b'] = promoted(2)
  await app.registerVersion(baseOpts, mockCtx)
  await app.confirmActivation('my-app', 'v1', mockCtx)
  await app.registerVersion({ ...baseOpts, versionLabel: 'v2', deploymentId: 'dep-2', controllerName: 'my-app-v2', serviceName: 'my-app-v2-svc' }, mockCtx)
  assert.equal(store[0].status, 'active')
  assert.equal(main.commands.filter(c => c.command === 'durable-objects-drain').length, 0)
  await app.confirmActivation('my-app', 'v2', mockCtx)
  assert.equal(store[0].status, 'draining')
  store[0].drainedAt = new Date(Date.now() - 1000).toISOString()

  await triggerLeader()
  await setTimeout(120)
  assert.equal(store[0].status, 'draining')
  assert.ok(store[0].overdueAt)
  assert.equal(notifications.length, 1)
  assert.equal(audits.filter(a => a.event === 'recommendation').length, 0)
})
