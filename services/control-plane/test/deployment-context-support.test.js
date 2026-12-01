'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { unsupportedApplications } = require('../lib/deployment-context-support')

test('a pod whose Watt-extra gives the context needs a Lavoratore which reads it', () => {
  const state = (lavoratore, capabilities = ['application-command']) => ({
    metadata: { platformaticVersion: '3.80.0', ...(capabilities ? { wattExtra: { version: '1.21.0', capabilities } } : {}) },
    services: [
      { id: 'front', type: 'next', version: '0.1.0' },
      { id: 'objects', type: 'lavoratore', version: lavoratore }
    ]
  })

  // From the minimum on, the image is fine
  assert.deepStrictEqual(unsupportedApplications(state('0.12.1'), '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications(state('0.13.0'), '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications(state('1.0.0-alpha.2'), '0.12.1'), [])

  // An earlier Lavoratore, or one which tells no version, is told, with the application
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0'), '0.12.1'), [{ id: 'objects', version: '0.12.0' }])
  assert.deepStrictEqual(unsupportedApplications(state('0.9.7'), '0.12.1'), [{ id: 'objects', version: '0.9.7' }])
  assert.deepStrictEqual(unsupportedApplications(state(undefined), '0.12.1'), [{ id: 'objects', version: null }])
  assert.deepStrictEqual(unsupportedApplications({ ...state('0.12.0'), services: [{ id: 'objects', type: '@platformatic/lavoratore', version: '0.12.0' }] }, '0.12.1'), [{ id: 'objects', version: '0.12.0' }])

  // A Watt-extra which predates the context patches the configuration of any Lavoratore
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0', null), '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0', []), '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0', ['something-else']), '0.12.1'), [])

  // No minimum, no check; and a pod without Lavoratore has nothing to tell
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0'), ''), [])
  assert.deepStrictEqual(unsupportedApplications(state('0.12.0'), undefined), [])
  assert.deepStrictEqual(unsupportedApplications({ metadata: state('0.12.0').metadata, services: [{ id: 'front', type: 'next' }] }, '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications({ metadata: state('0.12.0').metadata }, '0.12.1'), [])
  assert.deepStrictEqual(unsupportedApplications(null, '0.12.1'), [])
})
