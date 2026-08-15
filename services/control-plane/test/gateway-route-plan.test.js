'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const gatewayPlugin = require('../plugins/gateway')

// A provider that does not speak the Gateway API receives the neutral route plan
// and renders it itself. Kubernetes keeps receiving a rendered HTTPRoute, on the
// same endpoint and in the same shape as before.

function buildApp (env, machinistMock, currentGeneration) {
  const app = fastify({ logger: false })

  app.register(fp(async (app) => {
    app.decorate('env', env)
  }, { name: 'env' }))

  app.register(fp(async (app) => {
    app.decorate('machinist', machinistMock)
  }, { name: 'machinist' }))

  if (currentGeneration !== undefined) {
    app.register(fp(async (app) => {
      app.decorate('platformatic', {
        db: {
          tx: async (fn) => fn({
            query: async (query) => query.strings.join(' ').includes('FROM routing_generations')
              ? [{ routingGeneration: currentGeneration }]
              : []
          })
        },
        sql: (strings, ...values) => ({ strings: [...strings], values })
      })
    }, { name: 'platformatic-db' }))
  }

  app.register(fp(async (app) => {
    app.decorate('resolveActuationMode', async () => ({ mode: 'observe' }))
  }, { name: 'actuation-policy' }))

  // Only the plugin name is needed: these tests never pass an applicationId, so
  // the gateway resolves its settings from env rather than from a stored policy.
  app.register(fp(async () => {}, { name: 'skew-policy' }))

  app.register(gatewayPlugin)
  return app
}

function machinistMock (calls) {
  return {
    listGateways: () => [{ metadata: { name: 'platform-gateway', namespace: 'platformatic' } }],
    applyHTTPRoute: (namespace, httpRoute) => {
      calls.push({ kind: 'httproute', namespace, payload: httpRoute })
      return httpRoute
    },
    applyRoutePlan: (namespace, plan) => {
      calls.push({ kind: 'routeplan', namespace, payload: plan })
      return plan
    }
  }
}

const hostnameApp = {
  appName: 'myapp',
  namespace: 'platformatic',
  pathPrefix: null,
  hostname: 'myapp.example.com',
  productionVersion: { versionId: 'v2', serviceName: 'myapp-v2', port: 3042, queryCapable: true },
  drainingVersions: [{ versionId: 'v1', serviceName: 'myapp-v1', port: 3042, queryCapable: true }]
}

test('ecs receives the route plan, not an HTTPRoute', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].kind, 'routeplan')
  assert.strictEqual(calls[0].payload.appName, 'myapp')
  assert.strictEqual(calls[0].payload.hostname, 'myapp.example.com')
  // The plan is provider-neutral: no Gateway API vocabulary anywhere in it.
  assert.strictEqual(calls[0].payload.kind, undefined)
  assert.strictEqual(calls[0].payload.spec, undefined)
})

test('kubernetes still receives a rendered HTTPRoute', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'k8s', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].kind, 'httproute')
  assert.strictEqual(calls[0].payload.kind, 'HTTPRoute')
  assert.ok(calls[0].payload.spec.rules.length > 0)
})

test('an unset provider is treated as kubernetes, not as a third provider', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(calls[0].kind, 'httproute')
})

test('a path-routed application is refused on ecs', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await assert.rejects(
    () => app.applyHTTPRoute({ ...hostnameApp, hostname: null, pathPrefix: '/myapp' }, { logger: app.log }),
    err => err.code === 'PLT_CONTROL_PLANE_PATH_ROUTING_NOT_SUPPORTED_BY_PROVIDER' &&
      err.statusCode === 400 &&
      /myapp/.test(err.message)
  )
  assert.strictEqual(calls.length, 0, 'nothing should be applied when the app is refused')
})

test('a path-routed application is still fine on kubernetes', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'k8s' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute({ ...hostnameApp, hostname: null, pathPrefix: '/myapp' }, { logger: app.log })
  assert.strictEqual(calls[0].kind, 'httproute')
})

test('planHTTPRoute returns the plan as the manifest on ecs', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  const step = await app.planHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(step.kind, 'RoutePlan')
  assert.strictEqual(step.manifest.appName, 'myapp')
  assert.strictEqual(step.command, null, 'ECS advice must not duplicate the AWS reconciler as shell')
  assert.ok(step.manifest.rules.length > 0, 'the structured route intent is preserved')
  assert.strictEqual(calls.length, 0, 'planning must not apply anything')
})

test('an applied ECS plan carries an ordering stamp', async (t) => {
  // Without it the provider has nothing to order against: it would create
  // unstamped rules that no later plan can be checked for staleness.
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(calls.length, 1)
  assert.ok(Number.isFinite(calls[0].payload.emittedAt), 'applied plans must be stamped')
})

test('an applied plan is refused if its generation changed before the lock', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls),
    8
  )
  await app.ready()
  t.after(() => app.close())

  await assert.rejects(
    () => app.applyHTTPRoute({ ...hostnameApp, routingGeneration: 7 }, { logger: app.log }),
    err => err.code === 'PLT_CONTROL_PLANE_ROUTING_GENERATION_CHANGED' && err.statusCode === 409
  )
  assert.strictEqual(calls.length, 0)
})

test('an applied plan runs while holding its current generation lock', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls),
    7
  )
  await app.ready()
  t.after(() => app.close())

  await app.applyHTTPRoute({ ...hostnameApp, routingGeneration: 7 }, { logger: app.log })
  assert.strictEqual(calls.length, 1)
  assert.strictEqual(calls[0].payload.generation, 7)
})

test('an advised ECS plan carries an ordering stamp too', async (t) => {
  // Advise plans are applied by someone else, later, so they are the ones most
  // likely to arrive stale. An unstamped one is either unorderable (against a
  // fresh listener) or refused outright (against a stamped one).
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  const step = await app.planHTTPRoute(hostnameApp, { logger: app.log })

  assert.ok(Number.isFinite(step.manifest.emittedAt), 'advised plans must be stamped')
  assert.strictEqual(calls.length, 0, 'planning must not apply anything')
})

test('planHTTPRoute still emits a kubectl command on kubernetes', async (t) => {
  const calls = []
  const app = buildApp(
    { PLT_FEATURE_SKEW_PROTECTION: 'true', PLT_MACHINIST_PROVIDER: 'k8s' },
    machinistMock(calls)
  )
  await app.ready()
  t.after(() => app.close())

  const step = await app.planHTTPRoute(hostnameApp, { logger: app.log })

  assert.strictEqual(step.kind, 'HTTPRoute')
  assert.match(step.command, /^kubectl apply -n platformatic/)
  assert.strictEqual(calls.length, 0)
})
