'use strict'

const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const {
  getTimezoneOffsetMinutes,
  formatTimezoneOffset,
  formatSuggestionWhen
} = require('../../plugins/planner/suggestion-formatting')

const JUL = Date.UTC(2026, 6, 15, 12) // fixed "current offset" reference (summer)
const JAN = Date.UTC(2026, 0, 15, 12) // winter

describe('getTimezoneOffsetMinutes', () => {
  test('is 0 for UTC', () => {
    assert.equal(getTimezoneOffsetMinutes('UTC', JUL), 0)
  })
  test('handles half-hour zones', () => {
    assert.equal(getTimezoneOffsetMinutes('Asia/Kolkata', JUL), 330)
  })
  test('is DST-sensitive', () => {
    assert.equal(getTimezoneOffsetMinutes('Europe/Berlin', JAN), 60)
    assert.equal(getTimezoneOffsetMinutes('Europe/Berlin', JUL), 120)
  })
  test('handles negative offsets', () => {
    assert.equal(getTimezoneOffsetMinutes('America/Chicago', JUL), -300)
  })
})

describe('formatTimezoneOffset', () => {
  test('formats whole and fractional hours', () => {
    assert.equal(formatTimezoneOffset(120), 'UTC+2')
    assert.equal(formatTimezoneOffset(-300), 'UTC-5')
    assert.equal(formatTimezoneOffset(330), 'UTC+5:30')
    assert.equal(formatTimezoneOffset(0), 'UTC+0')
  })
})

describe('formatSuggestionWhen', () => {
  // Cluster Berlin (UTC+2 in July). Slot windows are 60 min; slotOfDay is 1-based.
  const WHEN = 'Every Monday, from 5 PM to 6 PM'

  test('identical offsets return the same text for both timezones', () => {
    const r = formatSuggestionWhen(WHEN, 18, 60, 'Europe/Berlin', 'Europe/Berlin', JUL)
    assert.equal(r.when, WHEN)
    assert.equal(r.whenLocal, WHEN)
  })

  test('same-day shift renders both finished strings', () => {
    // Slot 18 = 17:00-18:00 Berlin wall = 16:00-17:00 London (UTC+1)
    const r = formatSuggestionWhen(WHEN, 18, 60, 'Europe/Berlin', 'Europe/London', JUL)
    assert.equal(r.when, 'Every Monday, from 5 PM to 6 PM (cluster, UTC+2)')
    assert.equal(r.whenLocal, '↳ your time: 4 PM – 5 PM (UTC+1)')
  })

  test('forward day crossing gets the next-day marker', () => {
    // Slot 24 = 23:00-24:00 Berlin = 07:00-08:00 NEXT day in Sydney (UTC+10)
    const r = formatSuggestionWhen(WHEN, 24, 60, 'Europe/Berlin', 'Australia/Sydney', JUL)
    assert.equal(r.whenLocal, '↳ your time: 7 AM – 8 AM, next day (UTC+10)')
  })

  test('backward day crossing gets the previous-day marker', () => {
    // Slot 1 = 00:00-01:00 Berlin = 17:00-18:00 PREVIOUS day in Chicago (UTC-5)
    const r = formatSuggestionWhen(WHEN, 1, 60, 'Europe/Berlin', 'America/Chicago', JUL)
    assert.equal(r.whenLocal, '↳ your time: 5 PM – 6 PM, previous day (UTC-5)')
  })

  test('half-hour client offsets render fractional clocks', () => {
    // Slot 18 = 17:00-18:00 Berlin = 20:30-21:30 Kolkata (+3:30 delta)
    const r = formatSuggestionWhen(WHEN, 18, 60, 'Europe/Berlin', 'Asia/Kolkata', JUL)
    assert.equal(r.whenLocal, '↳ your time: 8:30 PM – 9:30 PM (UTC+5:30)')
  })

  test('window straddling local midnight anchors the marker to the start', () => {
    // Slot 23 = 22:00-23:00 Berlin = 23:30-00:30 Tehran (+3:30 year-round => +1:30 delta):
    // the START is still the same local day, so no day marker despite the end crossing midnight.
    const r = formatSuggestionWhen(WHEN, 23, 60, 'Europe/Berlin', 'Asia/Tehran', JUL)
    assert.equal(r.whenLocal, '↳ your time: 11:30 PM – 12:30 AM (UTC+3:30)')
  })

  test('a legacy row without a stored when keeps it absent but still gets the local row', () => {
    const r = formatSuggestionWhen(
      undefined,
      18,
      60,
      'Europe/Berlin',
      'Europe/London',
      JUL
    )
    assert.equal(r.when, undefined)
    assert.equal(r.whenLocal, '↳ your time: 4 PM – 5 PM (UTC+1)')
  })
})
