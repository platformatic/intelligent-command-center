'use strict'

const { test } = require('node:test')
const assert = require('node:assert')

const { buildRoutePlan, QUERY_PARAM_NAME, PREVIEW_HEADER_NAME } = require('../lib/route-plan')

function version (id, opts = {}) {
  return {
    versionId: id,
    serviceName: `my-app-${id}-svc`,
    port: 3042,
    queryCapable: opts.queryCapable ?? false
  }
}

const base = {
  appName: 'my-app',
  namespace: 'platformatic',
  pathPrefix: '/my-app',
  productionVersion: version('v2')
}

test('an app with no other versions is one default rule', () => {
  const plan = buildRoutePlan({ ...base })
  assert.strictEqual(plan.rules.length, 1)
  assert.deepStrictEqual(plan.rules[0].match, { kind: 'default' })
  assert.strictEqual(plan.rules[0].versionId, 'v2')
})

test('the default rule is always last', () => {
  const plan = buildRoutePlan({
    ...base,
    drainingVersions: [version('v1')],
    stagedVersions: [version('v3')]
  })
  const defaults = plan.rules.filter(r => r.match.kind === 'default')
  assert.strictEqual(defaults.length, 1)
  assert.strictEqual(plan.rules.at(-1).match.kind, 'default')
})

test('staged versions are ordered before draining versions', () => {
  const plan = buildRoutePlan({
    ...base,
    drainingVersions: [version('v1')],
    stagedVersions: [version('v3')]
  })
  const order = plan.rules.map(r => r.versionId)
  assert.ok(order.indexOf('v3') < order.indexOf('v1'))
})

test('cookie mode pins on the cookie and issues one on the default rule', () => {
  const plan = buildRoutePlan({ ...base, drainingVersions: [version('v1')], routingMode: 'cookie' })
  const pin = plan.rules.find(r => r.match.kind === 'cookie')
  assert.deepStrictEqual(pin.match, { kind: 'cookie', name: '__plt_dpl', value: 'v1' })
  assert.strictEqual(plan.rules.at(-1).issueCookie, true)
})

test('query mode pins on the query parameter and issues no cookie', () => {
  const plan = buildRoutePlan({
    ...base,
    productionVersion: version('v2', { queryCapable: true }),
    drainingVersions: [version('v1', { queryCapable: true })],
    routingMode: 'query'
  })
  const pin = plan.rules.find(r => r.match.kind === 'queryParam')
  assert.deepStrictEqual(pin.match, { kind: 'queryParam', name: QUERY_PARAM_NAME, value: 'v1' })
  assert.strictEqual(plan.rules.at(-1).issueCookie, false)
  assert.strictEqual(plan.rules.some(r => r.match.kind === 'cookie'), false)
})

test('the modes are exclusive: neither emits the other kind of match', () => {
  const cookie = buildRoutePlan({ ...base, drainingVersions: [version('v1')], routingMode: 'cookie' })
  assert.strictEqual(cookie.rules.some(r => r.match.kind === 'queryParam'), false)

  const query = buildRoutePlan({
    ...base,
    productionVersion: version('v2', { queryCapable: true }),
    drainingVersions: [version('v1', { queryCapable: true })],
    routingMode: 'query'
  })
  assert.strictEqual(query.rules.some(r => r.match.kind === 'cookie'), false)
})

test('a version that is not query-capable gets no pinning rule in query mode', () => {
  const plan = buildRoutePlan({
    ...base,
    productionVersion: version('v2', { queryCapable: true }),
    drainingVersions: [version('v1', { queryCapable: false })],
    routingMode: 'query'
  })
  assert.strictEqual(plan.rules.some(r => r.match.kind === 'queryParam' && r.versionId === 'v1'), false)
  // It keeps its preview rule: the header does not depend on the build.
  assert.ok(plan.rules.some(r => r.match.kind === 'header' && r.versionId === 'v1'))
})

test('an incapable version still gets a cookie rule in cookie mode', () => {
  const plan = buildRoutePlan({
    ...base,
    drainingVersions: [version('v1', { queryCapable: false })],
    routingMode: 'cookie'
  })
  assert.ok(plan.rules.some(r => r.match.kind === 'cookie' && r.versionId === 'v1'))
})

test('every non-production version gets a preview rule in both modes', () => {
  for (const routingMode of ['cookie', 'query']) {
    const plan = buildRoutePlan({
      ...base,
      drainingVersions: [version('v1')],
      stagedVersions: [version('v3')],
      routingMode
    })
    for (const id of ['v1', 'v3']) {
      const preview = plan.rules.find(r => r.match.kind === 'header' && r.versionId === id)
      assert.deepStrictEqual(preview.match, { kind: 'header', name: PREVIEW_HEADER_NAME, value: id }, routingMode)
    }
  }
})

test('a hostname with no path prefix serves from the root', () => {
  const plan = buildRoutePlan({ ...base, pathPrefix: null, hostname: 'my-app.example.com' })
  assert.strictEqual(plan.pathPrefix, '/')
  assert.strictEqual(plan.hostname, 'my-app.example.com')
})

test('every rule names a backend', () => {
  const plan = buildRoutePlan({
    ...base,
    drainingVersions: [version('v1')],
    stagedVersions: [version('v3')]
  })
  for (const rule of plan.rules) {
    assert.strictEqual(rule.backend.port, 3042)
    assert.strictEqual(rule.backend.serviceName, `my-app-${rule.versionId}-svc`)
  }
})
