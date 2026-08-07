// Run explicitly (the test:server borp script ignores src/**):
//   npx borp 'src/components/application/versions/*.test.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewUrl } from './versionPreview.js'

const reachable = {
  versionLabel: 'a1b2c3d4e5f6',
  buildDeploymentId: 'a1b2c3d4e5f6',
  status: 'draining',
  hostname: 'leads.plt',
  pathPrefix: '/'
}

test('a version built with its own label gets an opening URL', async () => {
  assert.strictEqual(previewUrl(reachable), 'https://leads.plt/?dpl=a1b2c3d4e5f6')
})

test('the active version is reachable too', async () => {
  // It has no pinning rule of its own, but `?dpl=<active>` falls through to the
  // default rule, which is the active version. So the link still works.
  assert.strictEqual(
    previewUrl({ ...reachable, status: 'active' }),
    'https://leads.plt/?dpl=a1b2c3d4e5f6'
  )
})

test('the path prefix is preserved, and the query comes last', async () => {
  // Order matters: appending the path after the query would fold it into the
  // query value and silently serve the wrong page.
  assert.strictEqual(
    previewUrl({ ...reachable, pathPrefix: '/api/leads' }),
    'https://leads.plt/api/leads?dpl=a1b2c3d4e5f6'
  )
})

test('a missing path prefix falls back to the root', async () => {
  assert.strictEqual(
    previewUrl({ ...reachable, pathPrefix: null }),
    'https://leads.plt/?dpl=a1b2c3d4e5f6'
  )
})

test('an expired version has no URL: its backend is gone', async () => {
  assert.strictEqual(previewUrl({ ...reachable, status: 'expired' }), null)
})

test('a version that reported no build id has no URL', async () => {
  // Nothing was baked, so its assets carry no ?dpl and no rule can match it.
  assert.strictEqual(previewUrl({ ...reachable, buildDeploymentId: null }), null)
  assert.strictEqual(previewUrl({ ...reachable, buildDeploymentId: undefined }), null)
  assert.strictEqual(previewUrl({ ...reachable, buildDeploymentId: '' }), null)
})

test('a version built as something else has no URL', async () => {
  // Its assets ask for a version the gateway does not route, so linking to
  // `?dpl=<label>` would reach the active version instead and look like it worked.
  assert.strictEqual(previewUrl({ ...reachable, buildDeploymentId: 'something-else' }), null)
})

test('a version with no hostname has no URL', async () => {
  assert.strictEqual(previewUrl({ ...reachable, hostname: null }), null)
})

test('a missing version is handled', async () => {
  assert.strictEqual(previewUrl(null), null)
  assert.strictEqual(previewUrl(undefined), null)
})
