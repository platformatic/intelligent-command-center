'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { validateCustomScheduleInput } = require('../../../lib/custom-schedules/validate')

const HOUR = 60 * 60 * 1000
const WINDOW = { windowMs: HOUR }
const ok = {
  dtstart: '2026-08-03T14:00:00.000Z', // Monday, on the hour
  dtend: '2026-08-03T16:00:00.000Z',
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  timezone: 'UTC',
  minPods: 5
}
const rejects = (input, code) =>
  assert.throws(() => validateCustomScheduleInput(input, WINDOW), (e) => e.code.includes(code))

test('accepts a valid weekly schedule, a one-shot, and Berlin wall-clock alignment', () => {
  validateCustomScheduleInput(ok, WINDOW)
  validateCustomScheduleInput({ ...ok, rrule: null }, WINDOW) // one-shot
  validateCustomScheduleInput({ // 14:00 Berlin = 12:00Z in summer — aligned in the WALL clock
    ...ok,
    timezone: 'Europe/Berlin',
    dtstart: '2026-08-03T12:00:00.000Z',
    dtend: '2026-08-03T14:00:00.000Z'
  }, WINDOW)
})

test('rejects each invalid field', () => {
  rejects({ ...ok, minPods: 0 }, 'INVALID_LIMITS')
  rejects({ ...ok, dtend: ok.dtstart }, 'INVALID_TIME') // end not after start
  rejects({ ...ok, dtstart: '2026-08-03T14:33:00.000Z' }, 'INVALID_TIME') // mid-slot
  rejects({ ...ok, dtend: '2026-08-05T14:00:00.000Z' }, 'INVALID_TIME') // > 24h
  rejects({ ...ok, timezone: 'Asia/Kathmandu' }, 'INVALID_TIMEZONE') // +05:45 offset
  rejects({ ...ok, timezone: 'Not/AZone' }, 'INVALID_TIMEZONE')
  rejects({ ...ok, rrule: 'BOGUS' }, 'INVALID_RRULE')
  rejects({ ...ok, rrule: 'BYDAY=MO' }, 'INVALID_RRULE') // no FREQ
})
