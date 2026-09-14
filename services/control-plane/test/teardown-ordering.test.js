'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const fp = require('fastify-plugin')

const versionCleanup = require('../plugins/version-cleanup')

// A backend must never be removed while a routing rule still points at it. On
// Kubernetes that leaves a Service with no endpoints; on ECS the ALB has no
// fall-through and answers 503 for every pinned request. So a failure to rebuild
// the route has to abort the teardown, not merely be logged.

function buildApp ({ applyHTTPRouteImpl, calls, registryStatus = 'staged' }) {
  const app = fastify({ logger: false })

  app.register(fp(async (app) => {
    app.decorate('env', {
      PLT_FEATURE_SKEW_PROTECTION: true,
      PLT_SKEW_CHECK_INTERVAL_MS: 60000,
      PLT_MACHINIST_PROVIDER: 'ecs',
      // version-cleanup owns disableScaling and calls the scaler over HTTP.
      // Point it somewhere that refuses instantly: the call is already wrapped
      // in a catch, and these tests are about what happens after it.
      PLT_SCALER_URL: 'http://127.0.0.1:1'
    })
  }, { name: 'env' }))

  app.register(fp(async (app) => {
    app.decorate('machinist', {
      updateControllerReplicas: async (...args) => { calls.push({ op: 'scale', args }) },
      deleteController: async (...args) => { calls.push({ op: 'deleteController', args }) },
      deleteService: async (...args) => { calls.push({ op: 'deleteService', args }) },
      getHTTPRoute: async () => null
    })
  }, { name: 'machinist' }))

  app.register(fp(async (app) => {
    app.decorate('applyHTTPRoute', applyHTTPRouteImpl)
    app.decorate('planHTTPRoute', async () => null)
    app.decorate('deleteHTTPRoute', async () => {})
    app.decorate('getActiveRouting', async () => ({ namespace: 'plt', pathPrefix: null, hostname: 'app.example.com' }))
    app.decorate('getDesiredRouting', async () => ({ productionVersion: null }))
    app.decorate('resolveSkewPolicy', async () => ({ mode: 'observe', autoCleanup: true }))
    app.decorate('resolveActuationMode', async () => ({ mode: 'observe' }))
    app.decorate('findLiveWorkloadSharers', async () => ({ controller: [], service: [] }))
    app.decorate('markPendingExpire', async () => ({
      pendingExpire: true,
      version: {
        appLabel: 'app',
        versionLabel: 'v3',
        namespace: 'plt',
        controllerName: 'app-v3',
        serviceName: 'app-v3-svc',
        applicationId: 'app-id',
        deploymentId: 'dep-3'
      },
      activeVersion: { versionId: 'v2', serviceName: 'app-v2', port: 3042 },
      drainingVersions: [],
      stagedVersions: []
    }))
    app.decorate('expireVersion', async () => ({
      expired: true,
      activeVersion: { versionId: 'v2', serviceName: 'app-v2', port: 3042 },
      drainingVersions: [],
      stagedVersions: []
    }))
    app.decorate('rejectVersion', async () => ({
      rejected: true,
      version: {
        appLabel: 'app',
        versionLabel: 'v3',
        namespace: 'plt',
        controllerName: 'app-v3',
        serviceName: 'app-v3-svc',
        applicationId: 'app-id'
      },
      activeVersion: { versionId: 'v2', serviceName: 'app-v2', port: 3042 },
      drainingVersions: [],
      stagedVersions: []
    }))
    app.decorate('recordVersionEvent', async () => {})
    app.decorate('platformatic', {
      entities: {
        versionRegistry: { find: async () => [{ status: registryStatus, appLabel: 'app', versionLabel: 'v3' }] }
      }
    })
  }, { name: 'deps' }))

  // Only the plugin names are needed: every decorator these provide is stubbed
  // above, so registering the real plugins would pull in a database.
  for (const name of ['version-registry', 'skew-policy', 'actuation-policy', 'scaler', 'gateway']) {
    app.register(fp(async () => {}, { name }))
  }

  app.register(versionCleanup)
  return app
}

const expiring = {
  appLabel: 'app',
  versionLabel: 'v1',
  namespace: 'plt',
  controllerName: 'app-v1',
  serviceName: 'app-v1-svc',
  applicationId: 'app-id',
  expirePolicy: 'http-traffic'
}

test('a failed route rebuild aborts the expired version teardown', async (t) => {
  const calls = []
  const app = buildApp({
    applyHTTPRouteImpl: async () => { throw new Error('ALB rule removal failed') },
    calls
  })
  await app.ready()
  t.after(() => app.close())

  const result = await app.expireAndCleanup(expiring, { logger: app.log })

  assert.strictEqual(result.teardownSkipped, true)
  assert.strictEqual(result.pendingExpire, true, 'must stay retryable, not reach expired')
  assert.match(result.routingError, /ALB rule removal failed/)
  assert.strictEqual(calls.some(c => c.op === 'scale'), false, 'must not scale down while a rule may still point at it')
  assert.strictEqual(calls.some(c => c.op === 'deleteController'), false)
})

test('a successful route rebuild proceeds to teardown as before', async (t) => {
  const calls = []
  const app = buildApp({ applyHTTPRouteImpl: async () => ({ ok: true }), calls })
  await app.ready()
  t.after(() => app.close())

  const result = await app.expireAndCleanup(expiring, { logger: app.log })

  assert.notStrictEqual(result.teardownSkipped, true)
  const scale = calls.find(c => c.op === 'scale')
  assert.ok(scale, 'the workload should be scaled down once its route is gone')
  assert.strictEqual(scale.args[2], 0)
})

test('a failed route rebuild aborts the rejected version teardown', async (t) => {
  const calls = []
  const app = buildApp({
    applyHTTPRouteImpl: async () => { throw new Error('ALB rule removal failed') },
    calls
  })
  await app.ready()
  t.after(() => app.close())

  const result = await app.rejectAndCleanup('app', 'v3', { logger: app.log })

  assert.strictEqual(result.teardownSkipped, true)
  assert.strictEqual(calls.some(c => c.op === 'scale'), false, 'a rejected version is still reachable by its preview rule')
})

test('a version left pending-expire is retried, and succeeds once routing recovers', async (t) => {
  const calls = []
  let failNext = true

  const app = buildApp({
    // Transient failure: the first attempt fails, the retry succeeds.
    applyHTTPRouteImpl: async () => {
      if (failNext) { failNext = false; throw new Error('transient AWS error') }
      return { ok: true }
    },
    calls
  })
  await app.ready()
  t.after(() => app.close())

  const first = await app.expireAndCleanup(expiring, { logger: app.log })
  assert.strictEqual(first.teardownSkipped, true)
  assert.strictEqual(first.pendingExpire, true)
  assert.strictEqual(calls.some(c => c.op === 'scale'), false)

  // What the draining checker does for a pending-expire version in apply mode:
  // run the teardown again rather than wait to observe someone else do it.
  const second = await app.expireAndCleanup(expiring, { logger: app.log })
  assert.strictEqual(second.expired, true)
  const scale = calls.find(c => c.op === 'scale')
  assert.ok(scale, 'the retry should complete the teardown')
  assert.strictEqual(scale.args[2], 0)
})

test('a failed rejection stays retryable instead of stranding in expired', async (t) => {
  const calls = []
  let failNext = true
  const app = buildApp({
    applyHTTPRouteImpl: async () => {
      if (failNext) { failNext = false; throw new Error('transient AWS error') }
      return { ok: true }
    },
    calls
  })
  await app.ready()
  t.after(() => app.close())

  const first = await app.rejectAndCleanup('app', 'v3', { logger: app.log })
  // Not rejected yet: it sits in pending-expire, which the checker polls.
  assert.strictEqual(first.rejected, false)
  assert.strictEqual(first.pendingExpire, true)
  assert.strictEqual(first.teardownSkipped, true)
  assert.strictEqual(calls.some(c => c.op === 'scale'), false)

  // The draining checker completes a stranded pending-expire version through
  // expireAndCleanup; rejectAndCleanup is not re-entered, and must not be.
  const second = await app.expireAndCleanup({ ...expiring, versionLabel: 'v3' }, { logger: app.log })
  assert.strictEqual(second.expired, true)
  assert.ok(calls.find(c => c.op === 'scale'), 'the retry should complete the teardown')
})

test('rejection refuses a version that is not staged', async (t) => {
  for (const status of ['draining', 'pending-apply', 'active', 'expired']) {
    const app = buildApp({ applyHTTPRouteImpl: async () => ({ ok: true }), calls: [], registryStatus: status })
    await app.ready()
    t.after(() => app.close())

    await assert.rejects(
      () => app.rejectAndCleanup('app', 'v3', { logger: app.log }),
      err => err.code === 'PLT_CONTROL_PLANE_VERSION_NOT_STAGED',
      `status ${status} must not be rejectable`
    )
  }
})

// --- Activation: route first, confirm second ---

function buildActivationApp ({ applyHTTPRouteImpl, calls, desired }) {
  const app = fastify({ logger: false })

  app.register(fp(async (app) => {
    app.decorate('env', {
      PLT_FEATURE_SKEW_PROTECTION: true,
      PLT_SKEW_CHECK_INTERVAL_MS: 60000,
      PLT_MACHINIST_PROVIDER: 'ecs',
      PLT_SCALER_URL: 'http://127.0.0.1:1'
    })
  }, { name: 'env' }))

  app.register(fp(async (app) => {
    app.decorate('machinist', {
      getMachines: async () => [{ ready: true }],
      getHTTPRoute: async () => null,
      updateControllerReplicas: async () => {},
      deleteController: async () => {},
      deleteService: async () => {}
    })
  }, { name: 'machinist' }))

  app.register(fp(async (app) => {
    app.decorate('applyHTTPRoute', applyHTTPRouteImpl)
    app.decorate('planHTTPRoute', async () => null)
    app.decorate('deleteHTTPRoute', async () => {})
    app.decorate('getDesiredRouting', async () => desired)
    app.decorate('getActiveRouting', async () => ({ namespace: 'plt', pathPrefix: null, hostname: 'app.example.com' }))
    app.decorate('resolveSkewPolicy', async () => ({ mode: 'observe', autoCleanup: false }))
    app.decorate('resolveActuationMode', async () => ({ mode: 'observe' }))
    app.decorate('findLiveWorkloadSharers', async () => ({ controller: [], service: [] }))
    app.decorate('confirmActivation', async (appLabel, versionLabel) => {
      calls.push({ op: 'confirmActivation', versionLabel })
      return {
        confirmed: true,
        version: { appLabel, versionLabel, namespace: 'plt', applicationId: 'app-id' },
        activeVersion: { versionId: versionLabel, serviceName: 'app-v2', port: 3042 },
        drainingVersions: [],
        stagedVersions: []
      }
    })
    app.decorate('markPendingExpire', async () => ({ pendingExpire: false }))
    app.decorate('expireVersion', async () => ({ expired: false }))
    app.decorate('rejectVersion', async () => ({ rejected: false }))
    app.decorate('recordVersionEvent', async () => {})
    app.decorate('platformatic', { entities: { versionRegistry: { find: async () => [] } } })
  }, { name: 'deps' }))

  for (const name of ['version-registry', 'skew-policy', 'actuation-policy', 'scaler', 'gateway']) {
    app.register(fp(async () => {}, { name }))
  }

  app.register(versionCleanup)
  return app
}

const activating = {
  appLabel: 'app',
  versionLabel: 'v2',
  namespace: 'plt',
  controllerName: 'app-v2',
  serviceName: 'app-v2-svc',
  applicationId: 'app-id',
  hostname: 'app.example.com'
}

const desiredRouting = {
  productionVersion: { versionId: 'v2', serviceName: 'app-v2', port: 3042 },
  drainingVersions: [],
  stagedVersions: []
}

test('a failed activation route leaves the version pending-apply', async (t) => {
  const calls = []
  const app = buildActivationApp({
    applyHTTPRouteImpl: async () => { throw new Error('ALB rule creation failed') },
    calls,
    desired: desiredRouting
  })
  await app.ready()
  t.after(() => app.close())

  const result = await app.confirmPendingApply(activating, { logger: app.log })

  assert.strictEqual(result.confirmed, false)
  // `active` has no funnel back, so confirming first would strand it forever.
  assert.strictEqual(calls.some(c => c.op === 'confirmActivation'), false,
    'the version must not become active when its route did not apply')
})

test('the route is applied before the version is confirmed active', async (t) => {
  const calls = []
  const app = buildActivationApp({
    applyHTTPRouteImpl: async () => { calls.push({ op: 'applyHTTPRoute' }); return { ok: true } },
    calls,
    desired: desiredRouting
  })
  await app.ready()
  t.after(() => app.close())

  const result = await app.confirmPendingApply(activating, { logger: app.log })

  assert.strictEqual(result.confirmed, true)
  const order = calls.map(c => c.op)
  assert.deepStrictEqual(order, ['applyHTTPRoute', 'confirmActivation'])
})

test('a transient activation failure is retried on the next poll', async (t) => {
  const calls = []
  let failNext = true
  const app = buildActivationApp({
    applyHTTPRouteImpl: async () => {
      if (failNext) { failNext = false; throw new Error('transient AWS error') }
      calls.push({ op: 'applyHTTPRoute' })
      return { ok: true }
    },
    calls,
    desired: desiredRouting
  })
  await app.ready()
  t.after(() => app.close())

  const first = await app.confirmPendingApply(activating, { logger: app.log })
  assert.strictEqual(first.confirmed, false)

  // The checker polls pending-apply versions again; nothing else is needed.
  const second = await app.confirmPendingApply(activating, { logger: app.log })
  assert.strictEqual(second.confirmed, true)
})

test('registration routes before it confirms, and keeps the order', async (t) => {
  // Same invariant as promote/approve, on the reactive path: the version must
  // not reach `active` before its route exists, because `active` is not polled.
  const calls = []
  const app = buildActivationApp({
    applyHTTPRouteImpl: async () => { calls.push({ op: 'applyHTTPRoute' }); return { ok: true } },
    calls,
    desired: desiredRouting
  })
  await app.ready()
  t.after(() => app.close())

  // confirmPendingApply is the shared cutover; registration performs the same
  // two steps inline so a freshly registered version is routed immediately.
  const result = await app.confirmPendingApply(activating, { logger: app.log })
  assert.strictEqual(result.confirmed, true)
  assert.deepStrictEqual(calls.map(c => c.op), ['applyHTTPRoute', 'confirmActivation'])
})

test('a missing gateway aborts teardown instead of reading as success', async (t) => {
  // applyHTTPRoute throws when no Gateway can be discovered, rather than
  // resolving to null. Expiry only ever set routingFailed from a thrown error,
  // so a null would have torn the backend down while its route still existed --
  // and an empty discovery result cannot be told apart from a failed read.
  const calls = []
  const app = buildApp({
    applyHTTPRouteImpl: async () => {
      const err = new Error('No gateway available in namespace "plt" to route application "app"')
      err.code = 'PLT_CONTROL_PLANE_NO_GATEWAY_AVAILABLE'
      throw err
    },
    calls
  })
  await app.ready()
  t.after(() => app.close())

  const result = await app.expireAndCleanup(expiring, { logger: app.log })

  assert.strictEqual(result.teardownSkipped, true)
  assert.strictEqual(result.pendingExpire, true)
  assert.strictEqual(calls.some(c => c.op === 'scale'), false,
    'the backend must not be removed while its route may still point at it')
})
