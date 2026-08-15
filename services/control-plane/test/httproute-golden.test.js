'use strict'

const { test } = require('node:test')
const assert = require('node:assert')

const { buildHTTPRoute } = require('../lib/httproute-builder')
const { cases } = require('./fixtures/route-cases')
const golden = require('./fixtures/httproute-golden.json')

// The Kubernetes output is now rendered from a provider-neutral route plan
// (lib/route-plan.js) rather than built directly. This pins the rendering across
// the matrix so a change made for another provider cannot quietly alter what
// Kubernetes gets. The fixture was verified against the pre-refactor builder.
//
// A diff here means either a deliberate change to the Kubernetes output, in
// which case regenerate the fixture, or an accident, in which case do not.

for (const { name, args } of cases) {
  test(`golden HTTPRoute: ${name}`, () => {
    assert.ok(golden[name], `no golden entry for "${name}" -- regenerate the fixture`)
    assert.deepStrictEqual(buildHTTPRoute(args), golden[name])
  })
}

test('golden fixture has no stale entries', () => {
  const expected = cases.map(c => c.name).sort()
  assert.deepStrictEqual(Object.keys(golden).sort(), expected)
})
