'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { reduceGrants, mergeRole } = require('../../lib/grants')

const A = 'app-a'
const B = 'app-b'

test('mergeRole keeps the highest role', () => {
  assert.equal(mergeRole(null, null), null)
  assert.equal(mergeRole('viewer', null), 'viewer')
  assert.equal(mergeRole(null, 'admin'), 'admin')
  assert.equal(mergeRole('viewer', 'admin'), 'admin')
  assert.equal(mergeRole('admin', 'viewer'), 'admin')
})

test('one team with a specific Watt', () => {
  assert.deepEqual(reduceGrants([
    { role: 'viewer', allApplications: false, applicationId: A }
  ]), { all: null, apps: { [A]: 'viewer' } })
})

test('two teams with different roles on the same Watt: highest wins', () => {
  assert.deepEqual(reduceGrants([
    { role: 'viewer', allApplications: false, applicationId: A },
    { role: 'admin', allApplications: false, applicationId: A },
    { role: 'viewer', allApplications: false, applicationId: B }
  ]), { all: null, apps: { [A]: 'admin', [B]: 'viewer' } })
})

test('all-Watts viewer plus a specific admin', () => {
  assert.deepEqual(reduceGrants([
    { role: 'viewer', allApplications: true, applicationId: null },
    { role: 'admin', allApplications: false, applicationId: A }
  ]), { all: 'viewer', apps: { [A]: 'admin' } })
})

test('a team with no Watts grants nothing', () => {
  assert.deepEqual(reduceGrants([
    { role: 'admin', allApplications: false, applicationId: null }
  ]), { all: null, apps: {} })
})

test('no memberships', () => {
  assert.deepEqual(reduceGrants([]), { all: null, apps: {} })
})
