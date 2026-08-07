'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toVersionRef, isQueryCapable } = require('../lib/version-ref')
const { isRoutableVersionLabel } = require('../lib/version')

const row = {
  versionLabel: 'v1.0.0',
  serviceName: 'myapp-v1',
  servicePort: 3042,
  buildDeploymentId: 'v1.0.0'
}

test('a version built with its own label is query-capable', async () => {
  assert.strictEqual(isQueryCapable(row), true)
  assert.deepStrictEqual(toVersionRef(row), {
    versionId: 'v1.0.0',
    serviceName: 'myapp-v1',
    port: 3042,
    queryCapable: true
  })
})

test('a version that reported no build id is not query-capable', async () => {
  assert.strictEqual(isQueryCapable({ ...row, buildDeploymentId: null }), false)
  assert.strictEqual(isQueryCapable({ ...row, buildDeploymentId: undefined }), false)
  assert.strictEqual(isQueryCapable({ ...row, buildDeploymentId: '' }), false)
})

test('a version whose build id drifted from its label is not query-capable', async () => {
  // CI baked a git SHA while ICC routes on a digest-derived id: the assets
  // carry ?dpl=abc123 but the route would match on plt_xyz.
  assert.strictEqual(isQueryCapable({ ...row, buildDeploymentId: 'abc123' }), false)
})

test('a digest-derived version can never be capable', async () => {
  // deriveVersion hashes the image digest, which only exists after the build,
  // so it cannot have been baked into that same build.
  const derived = { ...row, versionLabel: 'plt_5vQ2mKx8', buildDeploymentId: null }
  assert.strictEqual(isQueryCapable(derived), false)
})

// ── Version label charset (query routing key) ──

test('routable version labels: derived ids and ordinary image tags pass', async () => {
  assert.strictEqual(isRoutableVersionLabel('plt_5vQ2mKx8ZaB1cD3eF7gH9jK'), true)
  assert.strictEqual(isRoutableVersionLabel('1.2.3'), true)
  assert.strictEqual(isRoutableVersionLabel('v2.0.0-rc.1'), true)
  assert.strictEqual(isRoutableVersionLabel('a1b2c3d4e5f6'), true)
})

test('routable version labels: values that would not survive encodeURIComponent fail', async () => {
  assert.strictEqual(isRoutableVersionLabel('feature/branch'), false)
  assert.strictEqual(isRoutableVersionLabel('1.0+build'), false)
  assert.strictEqual(isRoutableVersionLabel('has space'), false)
  assert.strictEqual(isRoutableVersionLabel('a'.repeat(64)), false)
  assert.strictEqual(isRoutableVersionLabel(''), false)
  assert.strictEqual(isRoutableVersionLabel(null), false)
  assert.strictEqual(isRoutableVersionLabel(undefined), false)
})

// ── Deploy API version pattern ──
//
// The deploy route's schema pattern is stricter than isRoutableVersionLabel:
// an explicit version also becomes part of the Kubernetes resource name
// (`<app>-<version>`), which is lowercase RFC 1123. Kept in sync by hand, so
// this test states the intent.
const DEPLOY_VERSION_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/

test('deploy version pattern accepts values usable as a k8s resource name', async () => {
  assert.ok(DEPLOY_VERSION_PATTERN.test('a1b2c3d4e5f6'))
  assert.ok(DEPLOY_VERSION_PATTERN.test('1.2.3'))
  assert.ok(DEPLOY_VERSION_PATTERN.test('v2.0.0-rc.1'))
  assert.ok(DEPLOY_VERSION_PATTERN.test('published115'))
})

test('deploy version pattern rejects values that break resource naming', async () => {
  // Uppercase passes the URL-safety rule but fails `kubectl apply` with
  // "must be a lowercase RFC 1123 subdomain". Caught at the API instead.
  assert.strictEqual(DEPLOY_VERSION_PATTERN.test('adviseV1'), false)
  // Underscore is legal in a label value but not in a resource name, which is
  // why the derived plt_ ids are never used for naming.
  assert.strictEqual(DEPLOY_VERSION_PATTERN.test('plt_5vQ2mKx8'), false)
  assert.strictEqual(DEPLOY_VERSION_PATTERN.test('-leading'), false)
  assert.strictEqual(DEPLOY_VERSION_PATTERN.test('trailing-'), false)
  assert.strictEqual(DEPLOY_VERSION_PATTERN.test('feature/branch'), false)
})
