'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { findActiveController } = require('../../lib/active-controller')

test('selects the active controller instead of a newer pending controller', () => {
  const active = { controllerId: 'controller-active', deploymentId: 'deployment-active' }
  const pending = { controllerId: 'controller-pending', deploymentId: 'deployment-pending' }

  const controller = findActiveController(
    [pending, active],
    [
      { deploymentId: 'deployment-active', status: 'active' },
      { deploymentId: 'deployment-pending', status: 'pending-apply' }
    ]
  )

  assert.strictEqual(controller, active)
})

test('returns null when no active version has a controller', () => {
  const controller = findActiveController(
    [{ controllerId: 'controller-pending', deploymentId: 'deployment-pending' }],
    [{ deploymentId: 'deployment-pending', status: 'pending-apply' }]
  )

  assert.strictEqual(controller, null)
})
