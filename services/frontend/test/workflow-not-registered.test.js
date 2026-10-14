import { test } from 'node:test'
import assert from 'node:assert'
import { isWorkflowAppNotRegistered } from '../src/components/workflows/utils.js'

test('a 404 without a code means the Watt has no workflows', () => {
  // Body sent by the workflow service: its error handler drops `code`.
  const err = new Error('Failed to call GET /api/workflow/apps/leads-demo/runs?limit=10: Application leads-demo not found')
  err.status = 404
  err.code = undefined
  assert.strictEqual(isWorkflowAppNotRegistered(err), true)
})

test('WF_APP_NOT_FOUND means the Watt has no workflows', () => {
  const err = new Error('not found')
  err.code = 'WF_APP_NOT_FOUND'
  assert.strictEqual(isWorkflowAppNotRegistered(err), true)
})

test('other errors are failures', () => {
  for (const status of [401, 403, 500, 502]) {
    const err = new Error('boom')
    err.status = status
    assert.strictEqual(isWorkflowAppNotRegistered(err), false)
  }
  assert.strictEqual(isWorkflowAppNotRegistered(new Error('network')), false)
  assert.strictEqual(isWorkflowAppNotRegistered(null), false)
})
