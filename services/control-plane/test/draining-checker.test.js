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

function createMockMetricsServer (rpsMap) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    // RPS is keyed by ICC application id and deployment version. Watt-Extra
    // emits both labels directly, independently of the workload provider.
    const match = url.pathname.match(/^\/versions\/([^/]+)\/rps$/)
    if (match) {
      const versionLabel = decodeURIComponent(match[1])
      const applicationId = url.searchParams.get('applicationId')
      const rps = rpsMap[`${applicationId}:${versionLabel}`] ?? 0
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ rps }))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  return server
}

async function startMockMetrics (rpsMap) {
  const server = createMockMetricsServer(rpsMap)
  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port
  return { server, url: `http://127.0.0.1:${port}` }
}

function buildApp (opts = {}) {
  const app = fastify({ logger: false })
  const store = []
  const policyStore = opts.policyStore || []
  let idCounter = 0
  let policyIdCounter = 0
  const calls = {
    applyHTTPRoute: [],
    updateControllerReplicas: []
  }

  const httpGracePeriodMs = opts.httpGracePeriodMs || 0
  const httpMaxAliveMs = opts.httpMaxAliveMs || 999999999
  const workflowGracePeriodMs = opts.workflowGracePeriodMs || 0
  const workflowMaxAliveMs = opts.workflowMaxAliveMs || 999999999
  const checkIntervalMs = opts.checkIntervalMs || 50
  const trafficWindowMs = opts.trafficWindowMs || 1800000
  const metricsUrl = opts.metricsUrl || ''

  const leaderCallbacks = []
  const loseLeaderCallbacks = []

  app.register(fp(async (app) => {
    app.decorate('env', {
      PLT_FEATURE_SKEW_PROTECTION: 'true',
      PLT_SKEW_HTTP_GRACE_PERIOD_MS: httpGracePeriodMs,
      PLT_SKEW_HTTP_MAX_ALIVE_MS: httpMaxAliveMs,
      PLT_SKEW_WORKFLOW_GRACE_PERIOD_MS: workflowGracePeriodMs,
      PLT_SKEW_WORKFLOW_MAX_ALIVE_MS: workflowMaxAliveMs,
      PLT_SKEW_CHECK_INTERVAL_MS: checkIntervalMs,
      PLT_SKEW_TRAFFIC_WINDOW_MS: trafficWindowMs,
      PLT_SKEW_COOKIE_MAX_AGE: 43200,
      PLT_SKEW_AUTO_CLEANUP: false,
      PLT_METRICS_URL: metricsUrl,
      PLT_SCALER_URL: 'http://localhost:0'
    })
  }, { name: 'env' }))

  app.decorate('emitUpdate', async () => {})

  app.register(fp(async (app) => {
    app.decorate('onBecomeLeader', function (fn) {
      leaderCallbacks.push(fn)
    })
    app.decorate('onLoseLeadership', function (fn) {
      loseLeaderCallbacks.push(fn)
    })
  }, { name: 'leader', dependencies: ['env'] }))

  app.register(fp(async (app) => {
    app.decorate('platformatic', {
      db: {
        tx: async (fn) => fn({ query: async () => [] }),
        // The routing generation is read with SQL, so this has to answer.
        // Empty means "no generation recorded", which is what a fresh
        // application looks like.
        query: async () => []
      },
      sql: () => {},
      entities: {
        versionRegistry: {
          find: async ({ where }) => {
            return store.filter(row => {
              for (const [key, condition] of Object.entries(where)) {
                if (condition.eq !== undefined && row[key] !== condition.eq) return false
                if (condition.neq !== undefined && row[key] === condition.neq) return false
                if (condition.in !== undefined && !condition.in.includes(row[key])) return false
              }
              return true
            })
          },
          save: async ({ input }) => {
            if (input.id) {
              const idx = store.findIndex(r => r.id === input.id)
              if (idx !== -1) {
                store[idx] = { ...store[idx], ...input }
                return store[idx]
              }
            }
            const row = { id: String(++idCounter), createdAt: new Date().toISOString(), ...input }
            store.push(row)
            return row
          }
        },
        deployment: {
          save: async ({ input }) => {
            return input
          }
        },
        skewProtectionPolicy: {
          find: async ({ where }) => {
            return policyStore.filter(row => {
              for (const [key, condition] of Object.entries(where)) {
                if (condition.eq !== undefined && row[key] !== condition.eq) return false
              }
              return true
            })
          },
          save: async ({ input }) => {
            if (input.id) {
              const idx = policyStore.findIndex(r => r.id === input.id)
              if (idx !== -1) {
                policyStore[idx] = { ...policyStore[idx], ...input }
                return policyStore[idx]
              }
            }
            const row = { id: String(++policyIdCounter), ...input }
            policyStore.push(row)
            return row
          }
        }
      }
    })
  }, { name: 'platformatic-db' }))

  app.register(fp(async (app) => {
    app.decorate('getApplicationById', async (applicationId) => {
      return opts.archivedApplicationIds?.includes(applicationId) ? null : { id: applicationId }
    })
  }, { name: 'applications', dependencies: ['platformatic-db'] }))

  app.register(fp(async (app) => {
    app.decorate('machinist', {
      listGateways: async () => [{ metadata: { name: 'platformatic' } }],
      applyHTTPRoute: async (namespace, httpRoute, ctx) => {
        calls.applyHTTPRoute.push({ namespace, httpRoute })
        return httpRoute
      },
      updateControllerReplicas: async (controllerId, namespace, replicas, ctx) => {
        calls.updateControllerReplicas.push({ controllerId, namespace, replicas })
        return { name: controllerId, replicas, labels: {} }
      },
      deleteDeployment: async () => ({ status: 'Success' }),
      deleteService: async () => ({ status: 'Success' })
    })
  }, { name: 'machinist', dependencies: ['env'] }))

  app.register(fp(async (app) => {
    app.decorate('applyHTTPRoute', async (routeOpts, ctx) => {
      calls.applyHTTPRoute.push(routeOpts)
      return {}
    })
  }, { name: 'gateway', dependencies: ['env', 'machinist'] }))

  app.register(actuationPolicyPlugin)
  app.register(skewPolicyPlugin)
  app.register(versionRegistryPlugin)
  app.register(versionCleanupPlugin)
  app.register(drainingCheckerPlugin)

  app.addHook('onReady', async () => {
    if (app.disableScaling) {
      app.disableScaling = async () => ({ success: true })
    }
  })

  return {
    app,
    store,
    calls,
    triggerLeader: async () => {
      for (const fn of leaderCallbacks) {
        await fn()
      }
    },
    triggerLoseLeadership: async () => {
      for (const fn of loseLeaderCallbacks) {
        await fn()
      }
    }
  }
}

const mockCtx = {
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {}
  }
}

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

test('should expire draining versions with zero RPS from metrics', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, calls, triggerLeader } = buildApp({
    maxVersionAgeMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  assert.strictEqual(store[0].status, 'draining')

  // Backdate drainedAt past the traffic window so the RPS check kicks in
  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'expired')
  assert.ok(calls.updateControllerReplicas.length > 0)
})

test('should not expire draining versions for an archived application', async (t) => {
  const { app, store, calls, triggerLeader } = buildApp({
    archivedApplicationIds: ['app-1'],
    httpMaxAliveMs: 1,
    checkIntervalMs: 30
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 200).toISOString()

  await triggerLeader()
  await setTimeout(120)

  assert.strictEqual(store[0].status, 'draining')
  assert.strictEqual(calls.updateControllerReplicas.length, 0)
})

test('advise mode: recommends instead of expiring a zero-traffic draining version', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const policyStore = []
  const { app, store, calls, triggerLeader } = buildApp({
    checkIntervalMs: 30,
    metricsUrl: url,
    policyStore
  })
  await app.ready()
  t.after(() => app.close())

  // Register under observe so v1 actually drains, then switch the app to advise.
  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)
  assert.strictEqual(store[0].status, 'draining')

  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()
  policyStore.push({
    id: 'adv-app-1',
    applicationId: 'app-1',
    enabled: true,
    mode: 'advise',
    requiresApproval: false,
    httpGracePeriodMs: null,
    httpMaxAliveMs: null,
    workflowGracePeriodMs: null,
    workflowMaxAliveMs: null,
    maxAgeS: null,
    maxVersions: null,
    cookieName: null,
    autoCleanup: null
  })

  await triggerLeader()
  await setTimeout(150)

  // Advise mode: the checker advises, it does not scale the pod down.
  assert.strictEqual(store[0].status, 'draining')
  assert.strictEqual(calls.updateControllerReplicas.length, 0)
})

test('should NOT expire version within grace period even if RPS=0', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    httpGracePeriodMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 200).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'draining')
})

test('should force expire version past max alive regardless of traffic', async (t) => {
  const rpsMap = { 'app-1:v1': 100 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, calls, triggerLeader } = buildApp({
    httpGracePeriodMs: 0,
    httpMaxAliveMs: 50,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 200).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'expired')
  assert.ok(calls.updateControllerReplicas.length > 0)
})

test('should expire version past grace period when RPS=0', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, calls, triggerLeader } = buildApp({
    httpGracePeriodMs: 50,
    httpMaxAliveMs: 999999999,
    checkIntervalMs: 30,
    trafficWindowMs: 100,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  // Past grace period (50ms) and past traffic window (100ms)
  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'expired')
  assert.ok(calls.updateControllerReplicas.length > 0)
})

test('should NOT expire version past grace period when RPS > 0', async (t) => {
  const rpsMap = { 'app-1:v1': 42.5 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    httpGracePeriodMs: 50,
    httpMaxAliveMs: 999999999,
    checkIntervalMs: 30,
    trafficWindowMs: 100,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'draining')
})

test('should not expire draining versions that still have traffic', async (t) => {
  const rpsMap = { 'app-1:v1': 42.5 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  // Backdate past traffic window so policy check runs
  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(100)

  assert.strictEqual(store[0].status, 'draining')
})

test('should never touch active versions', async (t) => {
  const rpsMap = {}
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    httpMaxAliveMs: 1,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  store[0].createdAt = new Date(Date.now() - 10000).toISOString()

  await triggerLeader()
  await setTimeout(100)

  assert.strictEqual(store[0].status, 'active')
})

test('should handle multiple apps independently', async (t) => {
  const rpsMap = {
    'app-1:v1': 0,
    'app-2:v1': 25
  }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    maxVersionAgeMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  await app.registerVersion({
    ...baseOpts,
    applicationId: 'app-2',
    appLabel: 'other-app',
    versionLabel: 'v1',
    deploymentId: 'dep-3',
    controllerName: 'other-app-v1',
    serviceName: 'other-app-v1-svc'
  }, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    applicationId: 'app-2',
    appLabel: 'other-app',
    versionLabel: 'v2',
    deploymentId: 'dep-4',
    controllerName: 'other-app-v2',
    serviceName: 'other-app-v2-svc'
  }, mockCtx)

  // Backdate drainedAt past the traffic window so the RPS check kicks in
  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()
  store[2].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'expired')
  assert.strictEqual(store[2].status, 'draining')
})

test('should not run checker when not leader', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store } = buildApp({
    httpMaxAliveMs: 1,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 200).toISOString()

  // Do NOT call triggerLeader — the checker should not run
  await setTimeout(150)

  assert.strictEqual(store[0].status, 'draining')
})

test('should stop checker when leadership is lost', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader, triggerLoseLeadership } = buildApp({
    httpMaxAliveMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  // Start the checker then immediately lose leadership
  await triggerLeader()
  await triggerLoseLeadership()

  // Backdate past grace period — would expire if checker were still running
  store[0].drainedAt = new Date(Date.now() - 1000000000).toISOString()

  await setTimeout(150)

  assert.strictEqual(store[0].status, 'draining')
})

test('should use per-app max alive instead of global', async (t) => {
  const rpsMap = { 'app-1:v1': 100 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  // Global max alive is very long, but per-app policy has short max alive
  const policyStore = [{
    id: 'p1',
    applicationId: 'app-1',
    httpGracePeriodMs: 0,
    httpMaxAliveMs: 50,
    workflowGracePeriodMs: null,
    workflowMaxAliveMs: null,
    maxAgeS: null,
    maxVersions: null,
    cookieName: null,
    autoCleanup: null
  }]

  const { app, store, triggerLeader } = buildApp({
    httpMaxAliveMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url,
    policyStore
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  store[0].drainedAt = new Date(Date.now() - 200).toISOString()

  await triggerLeader()
  await setTimeout(150)

  // Should expire because per-app max alive (50ms) is exceeded, even though
  // global max alive (999999999) is not
  assert.strictEqual(store[0].status, 'expired')
})

test('workflow versions use separate grace period and max alive', async (t) => {
  const rpsMap = { 'app-1:v1': 0 }
  const { server, url } = await startMockMetrics(rpsMap)
  t.after(() => server.close())

  const { app, store, triggerLeader } = buildApp({
    httpGracePeriodMs: 0,
    httpMaxAliveMs: 999999999,
    workflowGracePeriodMs: 999999999,
    workflowMaxAliveMs: 999999999,
    checkIntervalMs: 30,
    metricsUrl: url
  })
  await app.ready()
  t.after(() => app.close())

  await app.registerVersion(baseOpts, mockCtx)
  await app.registerVersion({
    ...baseOpts,
    versionLabel: 'v2',
    deploymentId: 'dep-2',
    controllerName: 'my-app-v2',
    serviceName: 'my-app-v2-svc'
  }, mockCtx)

  // Mark v1 as workflow policy and backdate past traffic window
  store[0].expirePolicy = 'workflow'
  store[0].drainedAt = new Date(Date.now() - 2000000).toISOString()

  await triggerLeader()
  await setTimeout(150)

  // Workflow grace period is very long — should NOT expire
  assert.strictEqual(store[0].status, 'draining')
})
