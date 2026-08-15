'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const skewPolicyPlugin = require('../plugins/skew-policy')
const actuationPolicyPlugin = require('../plugins/actuation-policy')

function buildApp (opts = {}) {
  const app = fastify({ logger: false })
  const store = []
  const queries = []
  const operations = []
  let idCounter = 0

  const env = {
    PLT_FEATURE_SKEW_PROTECTION: opts.enabled !== false ? 'true' : '',
    PLT_SKEW_HTTP_GRACE_PERIOD_MS: opts.httpGracePeriodMs || 1800000,
    PLT_SKEW_HTTP_MAX_ALIVE_MS: opts.httpMaxAliveMs || 86400000,
    PLT_SKEW_WORKFLOW_GRACE_PERIOD_MS: opts.workflowGracePeriodMs || 3600000,
    PLT_SKEW_WORKFLOW_MAX_ALIVE_MS: opts.workflowMaxAliveMs || 259200000,
    PLT_SKEW_COOKIE_MAX_AGE: opts.cookieMaxAge || 43200,
    PLT_SKEW_AUTO_CLEANUP: !!opts.autoCleanup,
    PLT_SKEW_DEFAULT_ROUTING_MODE: opts.routingMode || 'query',
    PLT_MACHINIST_PROVIDER: opts.provider || 'k8s'
  }

  app.register(fp(async (app) => {
    app.decorate('env', env)
  }, { name: 'env' }))

  app.register(fp(async (app) => {
    app.decorate('platformatic', {
      // saveSkewPolicy raises the application's routing generation directly, so
      // this mock has to answer SQL as well as entity calls. Recorded rather than
      // ignored: one test asserts the bump actually happens.
      db: {
        query: async (q) => { queries.push(q); operations.push({ kind: 'query', query: q }); return [] },
        // saveSkewPolicy commits the row and its generation bump together, so the
        // mock has to run the callback rather than only expose query.
        tx: async (fn) => fn({
          query: async (q) => { queries.push(q); operations.push({ kind: 'query', query: q }); return [] }
        })
      },
      sql: (strings, ...values) => ({ strings: [...strings], values }),
      entities: {
        skewProtectionPolicy: {
          find: async ({ where }) => {
            return store.filter(row => {
              for (const [key, condition] of Object.entries(where)) {
                if (condition.eq !== undefined && row[key] !== condition.eq) return false
              }
              return true
            })
          },
          save: async ({ input }) => {
            operations.push({ kind: 'save' })
            if (input.id) {
              const idx = store.findIndex(r => r.id === input.id)
              if (idx !== -1) {
                store[idx] = { ...store[idx], ...input }
                return store[idx]
              }
            }
            const row = { id: String(++idCounter), ...input }
            store.push(row)
            return row
          }
        }
      }
    })
  }, { name: 'platformatic-db' }))

  // The actuation mode is resolved by the skew-independent actuation-policy
  // plugin, which skew-policy depends on. Register it (always on) first.
  app.register(actuationPolicyPlugin)
  app.register(skewPolicyPlugin)

  return { app, store, queries, operations }
}

test('should not register decorators when feature is disabled', async (t) => {
  const { app } = buildApp({ enabled: false })
  await app.ready()
  t.after(() => app.close())

  assert.strictEqual(app.resolveSkewPolicy, undefined)
  assert.strictEqual(app.getSkewPolicyOverrides, undefined)
  assert.strictEqual(app.saveSkewPolicy, undefined)
  assert.strictEqual(app.clusterSkewDefaults, undefined)
})

test('should register decorators when feature is enabled', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  assert.strictEqual(typeof app.resolveSkewPolicy, 'function')
  assert.strictEqual(typeof app.getSkewPolicyOverrides, 'function')
  assert.strictEqual(typeof app.saveSkewPolicy, 'function')
  assert.ok(app.clusterSkewDefaults)
})

test('clusterSkewDefaults should expose env values', async (t) => {
  const { app } = buildApp({
    httpGracePeriodMs: 5000,
    httpMaxAliveMs: 10000,
    workflowGracePeriodMs: 15000,
    workflowMaxAliveMs: 20000,
    cookieMaxAge: 100,
    autoCleanup: true
  })
  await app.ready()
  t.after(() => app.close())

  assert.deepStrictEqual(app.clusterSkewDefaults, {
    httpGracePeriodMs: 5000,
    httpMaxAliveMs: 10000,
    workflowGracePeriodMs: 15000,
    workflowMaxAliveMs: 20000,
    maxAgeS: 100,
    maxVersions: null,
    cookieName: '__plt_dpl',
    autoCleanup: true,
    enabled: true,
    mode: 'observe',
    requiresApproval: false,
    routingMode: 'query'
  })
})

test('resolveSkewPolicy should return cluster defaults when no per-app row', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  const policy = await app.resolveSkewPolicy('app-1')

  assert.strictEqual(policy.httpGracePeriodMs, 1800000)
  assert.strictEqual(policy.httpMaxAliveMs, 86400000)
  assert.strictEqual(policy.workflowGracePeriodMs, 3600000)
  assert.strictEqual(policy.workflowMaxAliveMs, 259200000)
  assert.strictEqual(policy.maxAgeS, 43200)
  assert.strictEqual(policy.maxVersions, null)
  assert.strictEqual(policy.cookieName, '__plt_dpl')
  assert.strictEqual(policy.autoCleanup, false)
})

test('resolveSkewPolicy should return overrides when set', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', {
    httpGracePeriodMs: 5000,
    httpMaxAliveMs: 10000,
    workflowGracePeriodMs: 15000,
    workflowMaxAliveMs: 20000,
    maxAgeS: 200,
    maxVersions: 3,
    cookieName: 'my_cookie',
    autoCleanup: true
  })

  const policy = await app.resolveSkewPolicy('app-1')

  assert.strictEqual(policy.httpGracePeriodMs, 5000)
  assert.strictEqual(policy.httpMaxAliveMs, 10000)
  assert.strictEqual(policy.workflowGracePeriodMs, 15000)
  assert.strictEqual(policy.workflowMaxAliveMs, 20000)
  assert.strictEqual(policy.maxAgeS, 200)
  assert.strictEqual(policy.maxVersions, 3)
  assert.strictEqual(policy.cookieName, 'my_cookie')
  assert.strictEqual(policy.autoCleanup, true)
})

test('resolveSkewPolicy forces requiresApproval off in advise mode', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  // Even with requiresApproval explicitly set, advise mode cannot enforce the
  // approval route-flip, so the resolved policy must report it off.
  await app.saveSkewPolicy('app-1', { mode: 'advise', requiresApproval: true })
  const advise = await app.resolveSkewPolicy('app-1')
  assert.strictEqual(advise.mode, 'advise')
  assert.strictEqual(advise.requiresApproval, false)

  // manage keeps the setting as-is.
  await app.saveSkewPolicy('app-1', { mode: 'manage', requiresApproval: true })
  const manage = await app.resolveSkewPolicy('app-1')
  assert.strictEqual(manage.mode, 'manage')
  assert.strictEqual(manage.requiresApproval, true)
})

test('resolveSkewPolicy should merge partial overrides with defaults', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { httpGracePeriodMs: 1000 })

  const policy = await app.resolveSkewPolicy('app-1')

  assert.strictEqual(policy.httpGracePeriodMs, 1000)
  assert.strictEqual(policy.httpMaxAliveMs, 86400000)
  assert.strictEqual(policy.workflowGracePeriodMs, 3600000)
  assert.strictEqual(policy.workflowMaxAliveMs, 259200000)
  assert.strictEqual(policy.maxAgeS, 43200)
  assert.strictEqual(policy.maxVersions, null)
  assert.strictEqual(policy.cookieName, '__plt_dpl')
  assert.strictEqual(policy.autoCleanup, false)
})

test('getSkewPolicyOverrides should return null when no row exists', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  const overrides = await app.getSkewPolicyOverrides('app-1')
  assert.strictEqual(overrides, null)
})

test('getSkewPolicyOverrides should return raw row when exists', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { httpGracePeriodMs: 5000 })

  const overrides = await app.getSkewPolicyOverrides('app-1')
  assert.strictEqual(overrides.httpGracePeriodMs, 5000)
  assert.strictEqual(overrides.applicationId, 'app-1')
})

test('saveSkewPolicy should create a new row', async (t) => {
  const { app, store } = buildApp()
  await app.ready()
  t.after(() => app.close())

  const saved = await app.saveSkewPolicy('app-1', { maxVersions: 2 })

  assert.strictEqual(store.length, 1)
  assert.strictEqual(saved.applicationId, 'app-1')
  assert.strictEqual(saved.maxVersions, 2)
})

test('saveSkewPolicy should update existing row', async (t) => {
  const { app, store } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { maxVersions: 2 })
  await app.saveSkewPolicy('app-1', { maxVersions: 5, cookieName: 'new_cookie' })

  assert.strictEqual(store.length, 1)
  assert.strictEqual(store[0].maxVersions, 5)
  assert.strictEqual(store[0].cookieName, 'new_cookie')
})

// ── Per-app versioning config (enabled / mode / requiresApproval) ──

test('resolveSkewPolicy returns per-app config defaults', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  const policy = await app.resolveSkewPolicy('app-1')
  assert.strictEqual(policy.enabled, true)
  assert.strictEqual(policy.mode, 'observe')
  assert.strictEqual(policy.requiresApproval, false)
})

test('resolveSkewPolicy returns per-app config overrides', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { enabled: false, mode: 'manage', requiresApproval: true })

  const policy = await app.resolveSkewPolicy('app-1')
  assert.strictEqual(policy.enabled, false)
  assert.strictEqual(policy.mode, 'manage')
  assert.strictEqual(policy.requiresApproval, true)
})

test('saveSkewPolicy persists per-app config fields', async (t) => {
  const { app, store } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { enabled: false, mode: 'advise', requiresApproval: true })

  assert.strictEqual(store[0].enabled, false)
  assert.strictEqual(store[0].mode, 'advise')
  assert.strictEqual(store[0].requiresApproval, true)
})

test('saveSkewPolicy rejects an invalid mode', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await assert.rejects(
    () => app.saveSkewPolicy('app-1', { mode: 'bogus' }),
    err => err.code === 'PLT_CONTROL_PLANE_INVALID_VERSIONING_MODE' && err.statusCode === 400
  )
})

test('unset per-app config inherits cluster defaults', async (t) => {
  const { app } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { httpGracePeriodMs: 1000 })

  const policy = await app.resolveSkewPolicy('app-1')
  assert.strictEqual(policy.enabled, true)
  assert.strictEqual(policy.mode, 'observe')
  assert.strictEqual(policy.requiresApproval, false)
})

test('routingMode falls back to the cluster default and is overridable per app', async (t) => {
  const policyStore = []
  const { app } = buildApp({ routingMode: 'query', policyStore })
  await app.ready()
  t.after(() => app.close())

  const applicationId = 'app-routing-1'

  // No row: inherit the cluster default.
  assert.strictEqual((await app.resolveSkewPolicy(applicationId)).routingMode, 'query')

  // A per-app override wins, so a fleet can migrate one application at a time.
  await app.saveSkewPolicy(applicationId, { routingMode: 'cookie' })
  assert.strictEqual((await app.resolveSkewPolicy(applicationId)).routingMode, 'cookie')

  // null means "inherit" again, matching every other column in this table.
  await app.saveSkewPolicy(applicationId, { routingMode: null })
  assert.strictEqual((await app.resolveSkewPolicy(applicationId)).routingMode, 'query')
})

test('saveSkewPolicy rejects an unknown routing mode', async (t) => {
  const { app } = buildApp({ policyStore: [] })
  await app.ready()
  t.after(() => app.close())

  await assert.rejects(
    app.saveSkewPolicy('app-bad-mode', { routingMode: 'header' }),
    /Invalid skew routing mode/
  )
})

test('cookie routing is refused on a provider whose load balancer cannot set it', async (t) => {
  // An ALB cannot add a response header, so cookie pinning is unsatisfiable on
  // ECS: the route would build cleanly and nothing would ever pin.
  const { app } = buildApp({ provider: 'ecs', policyStore: [] })
  await app.ready()
  t.after(() => app.close())

  await assert.rejects(
    app.saveSkewPolicy('app-ecs-cookie', { routingMode: 'cookie' }),
    /not supported by the "ecs" provider/
  )

  // query is fine there, and is what such a cluster must use.
  await assert.doesNotReject(app.saveSkewPolicy('app-ecs-query', { routingMode: 'query' }))
})

test('a stored cookie mode is coerced to query when the provider cannot honour it', async (t) => {
  // The row can become invalid after the fact: the app moves provider, or the
  // value predates the guard. Coerce at the single resolution point so callers
  // never build a route that silently pins nothing.
  const applicationId = 'app-routing-1'
  const policyStore = [{ id: '1', applicationId, routingMode: 'cookie' }]
  const { app } = buildApp({ provider: 'ecs', policyStore })
  await app.ready()
  t.after(() => app.close())

  const resolved = await app.resolveSkewPolicy(applicationId)
  assert.strictEqual(resolved.routingMode, 'query')
  assert.strictEqual(resolved.cookieRoutingSupported, false)
})

test('cookieRoutingSupported reflects the provider', async (t) => {
  const k8s = buildApp({ provider: 'k8s', policyStore: [] })
  await k8s.app.ready()
  t.after(() => k8s.app.close())
  assert.strictEqual((await k8s.app.resolveSkewPolicy('app-k8s')).cookieRoutingSupported, true)
})

test('saving a policy raises the routing generation', async (t) => {
  // Routing mode, cookie name and cookie lifetime live here, not in
  // version_registry, so changing one alters the route plan without changing any
  // version. Without this bump two different route intents would carry the same
  // generation, compare equal, and be free to apply out of order.
  const { app, queries } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { routingMode: 'query' })

  const sql = queries.map(q => q.strings.join('?')).join(' ')
  assert.match(sql, /INSERT INTO routing_generations/)
  assert.match(sql, /generation \+ 1/, 'increments rather than overwrites')
  assert.match(sql, /pg_advisory_xact_lock/, 'serialized against version transitions')
  assert.ok(queries.some(q => q.values.includes('app-1')), 'scoped to the application')
})

test('saving a policy takes the application lock before writing the policy', async (t) => {
  const { app, operations } = buildApp()
  await app.ready()
  t.after(() => app.close())

  await app.saveSkewPolicy('app-1', { routingMode: 'query' })

  const lock = operations.findIndex(operation =>
    operation.kind === 'query' && operation.query.strings.join(' ').includes('pg_advisory_xact_lock'))
  const save = operations.findIndex(operation => operation.kind === 'save')
  assert.ok(lock >= 0)
  assert.ok(save > lock, 'the policy write must happen after taking the version-transition lock')
})
