import { describe, test } from 'node:test'
import assert from 'node:assert'
import { formatTrafficWindow } from '../src/components/application/versions/trafficWindow.js'

describe('formatTrafficWindow', () => {
  test('labels the averaging window in the largest exact unit', () => {
    assert.equal(formatTrafficWindow(300000), '5 min')
    assert.equal(formatTrafficWindow(900000), '15 min')
    assert.equal(formatTrafficWindow(3600000), '1 h')
    assert.equal(formatTrafficWindow(90000), '90 s')
  })

  test('returns null when no window is known', () => {
    assert.equal(formatTrafficWindow(null), null)
    assert.equal(formatTrafficWindow(0), null)
  })
})
