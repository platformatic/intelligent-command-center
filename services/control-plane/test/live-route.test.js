'use strict'

const { test } = require('node:test')
const assert = require('node:assert')

const { routeReferencesVersion, routeDefaultsToVersion, routeIsAccepted } = require('../lib/live-route')

const version = { serviceName: 'myapp-v1-svc', versionLabel: 'v1' }
const active = { serviceName: 'myapp-v2-svc', versionLabel: 'v2' }

function httpRoute (rules) {
  return { spec: { rules } }
}

const cookieModeRoute = httpRoute([
  {
    matches: [{ path: { type: 'PathPrefix', value: '/' }, headers: [{ name: 'Cookie', type: 'RegularExpression', value: 'x' }] }],
    backendRefs: [{ name: 'myapp-v1-svc', port: 3042 }]
  },
  {
    matches: [{ path: { type: 'PathPrefix', value: '/' } }],
    backendRefs: [{ name: 'myapp-v2-svc', port: 3042 }]
  }
])

const queryModeRoute = httpRoute([
  {
    matches: [{ path: { type: 'PathPrefix', value: '/' }, queryParams: [{ type: 'Exact', name: 'dpl', value: 'v1' }] }],
    backendRefs: [{ name: 'myapp-v1-svc', port: 3042 }]
  },
  {
    matches: [{ path: { type: 'PathPrefix', value: '/' }, headers: [{ name: 'x-deployment-id', type: 'Exact', value: 'v1' }] }],
    backendRefs: [{ name: 'myapp-v1-svc', port: 3042 }]
  },
  {
    matches: [{ path: { type: 'PathPrefix', value: '/' } }],
    backendRefs: [{ name: 'myapp-v2-svc', port: 3042 }]
  }
])

const routePlan = {
  appName: 'myapp',
  rules: [
    { versionId: 'v1', match: { kind: 'queryParam' } },
    { versionId: 'v1', match: { kind: 'header' } },
    { versionId: 'v2', match: { kind: 'default' } }
  ]
}

test('finds a referenced version in an HTTPRoute', () => {
  assert.strictEqual(routeReferencesVersion(cookieModeRoute, version), true)
  assert.strictEqual(routeReferencesVersion(cookieModeRoute, { serviceName: 'nope', versionLabel: 'nope' }), false)
})

test('finds a referenced version in a route plan', () => {
  assert.strictEqual(routeReferencesVersion(routePlan, version), true)
  assert.strictEqual(routeReferencesVersion(routePlan, { serviceName: 'nope', versionLabel: 'nope' }), false)
})

test('a missing route references nothing', () => {
  assert.strictEqual(routeReferencesVersion(null, version), false)
  assert.strictEqual(routeDefaultsToVersion(null, version), false)
})

test('identifies the default backend in cookie mode', () => {
  assert.strictEqual(routeDefaultsToVersion(cookieModeRoute, active), true)
  assert.strictEqual(routeDefaultsToVersion(cookieModeRoute, version), false)
})

test('identifies the default backend in query mode', () => {
  // Regression: the previous inline reader excluded only rules with a `headers`
  // match, so the query pinning rule -- which has none -- was taken for the
  // default rule and the real active version was never confirmed.
  assert.strictEqual(routeDefaultsToVersion(queryModeRoute, active), true)
  assert.strictEqual(routeDefaultsToVersion(queryModeRoute, version), false)
})

test('identifies the default backend in a route plan', () => {
  assert.strictEqual(routeDefaultsToVersion(routePlan, active), true)
  assert.strictEqual(routeDefaultsToVersion(routePlan, version), false)
})

test('a plan with no default rule defaults to nothing', () => {
  const staged = { appName: 'myapp', rules: [{ versionId: 'v3', match: { kind: 'header' } }] }
  assert.strictEqual(routeDefaultsToVersion(staged, { versionLabel: 'v3' }), false)
  assert.strictEqual(routeReferencesVersion(staged, { versionLabel: 'v3' }), true)
})

test('a route plan is accepted by existing, since its rules are read back live', () => {
  // ECS has no status to inspect: the plan is reconstructed from the listener,
  // so its rules are on the load balancer by the time they can be read at all.
  // Requiring a Kubernetes-style Accepted condition would strand every ECS
  // version in pending-apply forever.
  assert.strictEqual(routeIsAccepted(routePlan), true)
  assert.strictEqual(routeIsAccepted({ appName: 'myapp', rules: [] }), false)
  assert.strictEqual(routeIsAccepted(null), false)
})

test('an HTTPRoute is accepted only when its controller says so', () => {
  const accepted = {
    ...cookieModeRoute,
    status: { parents: [{ conditions: [{ type: 'Accepted', status: 'True' }] }] }
  }
  const rejected = {
    ...cookieModeRoute,
    status: { parents: [{ conditions: [{ type: 'Accepted', status: 'False' }] }] }
  }
  assert.strictEqual(routeIsAccepted(accepted), true)
  assert.strictEqual(routeIsAccepted(rejected), false)
  // No status yet: applied but not programmed.
  assert.strictEqual(routeIsAccepted(cookieModeRoute), false)
})
