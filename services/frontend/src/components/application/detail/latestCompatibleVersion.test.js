// Run explicitly (the test:server borp script ignores src/**):
//   npx borp 'src/components/application/detail/*.test.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getLatestCompatibleVersion, isOutdated } from './latestCompatibleVersion.js'

const runtime = '@platformatic/runtime'
const loaded = {
  [runtime]: { 1: '1.53.4', 2: '2.75.0', 3: '3.69.0' }
}

test('picks the latest release of the app major', async () => {
  assert.strictEqual(getLatestCompatibleVersion('3.10.0', loaded, runtime), '3.69.0')
  assert.strictEqual(getLatestCompatibleVersion('2.0.0', loaded, runtime), '2.75.0')
})

test('an unknown major has nothing to compare against', async () => {
  assert.strictEqual(getLatestCompatibleVersion('4.0.0', loaded, runtime), null)
})

test('the store default (one string per package) never yields a version', async () => {
  // This is the shape the store starts with until /package_versions answers,
  // and what stays in place when that request fails. Indexing '1.52.2' by
  // major used to return a single character, e.g. '2' for a 3.x app.
  const stale = { [runtime]: '1.52.2' }
  for (const version of ['1.52.0', '2.0.0', '3.10.0']) {
    assert.strictEqual(getLatestCompatibleVersion(version, stale, runtime), null)
  }
})

test('a package the backend could not fetch is null', async () => {
  assert.strictEqual(getLatestCompatibleVersion('3.10.0', { [runtime]: null }, runtime), null)
  assert.strictEqual(getLatestCompatibleVersion('3.10.0', {}, runtime), null)
  assert.strictEqual(getLatestCompatibleVersion('3.10.0', undefined, runtime), null)
})

test('a missing or malformed app version is null', async () => {
  assert.strictEqual(getLatestCompatibleVersion(undefined, loaded, runtime), null)
  assert.strictEqual(getLatestCompatibleVersion('', loaded, runtime), null)
  assert.strictEqual(getLatestCompatibleVersion('latest', loaded, runtime), null)
})

test('a non-semver value in the per-major map is ignored', async () => {
  const broken = { [runtime]: { 3: '2' } }
  assert.strictEqual(getLatestCompatibleVersion('3.10.0', broken, runtime), null)
})

test('isOutdated only warns for a real, older version', async () => {
  assert.strictEqual(isOutdated('3.10.0', '3.69.0'), true)
  assert.strictEqual(isOutdated('3.69.0', '3.69.0'), false)
  assert.strictEqual(isOutdated('3.70.0', '3.69.0'), false)
  assert.strictEqual(isOutdated('3.10.0', null), false)
  assert.strictEqual(isOutdated('3.10.0', '2'), false)
  assert.strictEqual(isOutdated(undefined, '3.69.0'), false)
})
