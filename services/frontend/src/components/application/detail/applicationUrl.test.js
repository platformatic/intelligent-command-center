// Run explicitly (the test:server borp script ignores src/**):
//   npx borp 'src/components/application/detail/*.test.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applicationUrl } from './applicationUrl.js'

const active = { versionLabel: 'v2', status: 'active', hostname: 'lavoratore-demo.plt', pathPrefix: '/' }
const draining = { versionLabel: 'v1', status: 'draining', hostname: 'lavoratore-demo.plt', pathPrefix: '/' }
const expired = { versionLabel: 'v0', status: 'expired', hostname: 'old.plt', pathPrefix: '/' }

test('the active version gives the URL', () => {
  assert.equal(applicationUrl([active, draining, expired]), 'https://lavoratore-demo.plt/')
})

test('a path prefix is kept, and defaults to the root', () => {
  assert.equal(applicationUrl([{ ...active, pathPrefix: '/api/leads' }]), 'https://lavoratore-demo.plt/api/leads')
  assert.equal(applicationUrl([{ ...active, pathPrefix: null }]), 'https://lavoratore-demo.plt/')
})

test('a draining version still serves when nothing is active', () => {
  assert.equal(applicationUrl([draining, expired]), 'https://lavoratore-demo.plt/')
})

test('expired versions and versions without a hostname give no URL', () => {
  assert.equal(applicationUrl([expired]), null)
  assert.equal(applicationUrl([{ ...active, hostname: null }]), null)
  assert.equal(applicationUrl([]), null)
  assert.equal(applicationUrl(undefined), null)
})
