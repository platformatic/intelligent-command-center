// Run explicitly (the test:server borp script ignores src/**):
//   npx borp 'src/components/applications/all/*.test.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canOpenWatt, hasValidState } from './wattCardState.js'

const loaded = { services: [{ id: 'main' }] }

test('a Watt that was never deployed opens, so its deploy token is reachable', async () => {
  assert.strictEqual(canOpenWatt({ isDeployed: false, state: {} }), true)
  assert.strictEqual(canOpenWatt({ isDeployed: false }), true)
})

test('a deployed Watt opens once its state has loaded', async () => {
  assert.strictEqual(canOpenWatt({ isDeployed: true, state: loaded }), true)
})

test('a deployed Watt whose state has not loaded yet does not open', async () => {
  assert.strictEqual(canOpenWatt({ isDeployed: true, state: {} }), false)
  assert.strictEqual(canOpenWatt({ isDeployed: true, state: { services: [] } }), false)
  assert.strictEqual(canOpenWatt({ isDeployed: true }), false)
})

test('isDeployed defaults to true', async () => {
  assert.strictEqual(canOpenWatt({ state: {} }), false)
})

test('hasValidState needs at least one service', async () => {
  assert.strictEqual(hasValidState(loaded), true)
  assert.strictEqual(hasValidState({ services: [] }), false)
  assert.strictEqual(hasValidState(undefined), false)
})
