'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { versionByWorkload } = require('../lib/version')

// listVersions returns newest-first, which these fixtures mirror.
const v = (versionLabel, status, name) => ({
  versionLabel,
  status,
  controllerName: name,
  serviceName: name
})

test('one workload per version resolves to that version', () => {
  const map = versionByWorkload([
    v('v2', 'active', 'app-v2'),
    v('v1', 'draining', 'app-v1')
  ])

  assert.strictEqual(map.get('app-v2'), 'v2')
  assert.strictEqual(map.get('app-v1'), 'v1')
})

test('versions sharing one workload resolve to the live one', () => {
  // The no-skew shape: every deploy reuses the same Deployment, so all four
  // versions carry the same name and only the newest is still running. Taking
  // the last match would return the oldest, and the version-filtered pods view
  // would then drop the running pod and report zero.
  const map = versionByWorkload([
    v('plt_newest', 'active', 'leads-demo'),
    v('plt_older', 'expired', 'leads-demo'),
    v('plt_evenolder', 'expired', 'leads-demo'),
    v('plt_oldest', 'expired', 'leads-demo')
  ])

  assert.strictEqual(map.get('leads-demo'), 'plt_newest')
})

test('an all-expired workload still resolves, to its newest version', () => {
  // Pods of a superseded version must keep resolving; otherwise they vanish
  // from the view rather than showing up under the version they belong to.
  const map = versionByWorkload([
    v('plt_newer', 'expired', 'leads-demo'),
    v('plt_older', 'expired', 'leads-demo')
  ])

  assert.strictEqual(map.get('leads-demo'), 'plt_newer')
})

test('controllerName and serviceName both resolve, and blanks are skipped', () => {
  const map = versionByWorkload([
    { versionLabel: 'v1', status: 'active', controllerName: 'app-ctrl', serviceName: 'app-svc' },
    { versionLabel: 'v0', status: 'expired', controllerName: null, serviceName: null }
  ])

  assert.strictEqual(map.get('app-ctrl'), 'v1')
  assert.strictEqual(map.get('app-svc'), 'v1')
  assert.strictEqual(map.has(null), false)
  assert.strictEqual(map.size, 2)
})
