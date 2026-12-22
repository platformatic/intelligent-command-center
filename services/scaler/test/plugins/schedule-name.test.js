'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { getScheduleName, getUniqueName } = require('../../plugins/planner/schedule-name')

const nameOf = (start, durationMinutes, recurrence, timeZone = 'UTC') => {
  return getScheduleName({ start, timeZone, durationMinutes, recurrence })
}

test('a schedule\'s name: its days, then its time of day, in its own timezone, no number', () => {
  assert.equal(nameOf('2026-12-01T07:00:00', 600, ['RRULE:FREQ=DAILY']), 'daily-daytime')
  assert.equal(nameOf('2026-12-01T22:00:00', 540, ['RRULE:FREQ=DAILY']), 'daily-overnight')
  assert.equal(nameOf('2026-12-04T18:00:00', 180, ['RRULE:FREQ=WEEKLY;BYDAY=FR']), 'friday-evening')
  assert.equal(nameOf('2026-12-01T09:00:00', 480, ['RRULE:FREQ=WEEKLY;BYDAY=FR,MO,TU,WE,TH']), 'weekdays-business-hours')
  assert.equal(nameOf('2026-12-05T06:00:00', 180, ['RRULE:FREQ=WEEKLY;BYDAY=SA,SU']), 'weekends-morning')
  assert.equal(nameOf('2026-12-15T13:00:00', 60, ['RRULE:FREQ=MONTHLY;BYMONTHDAY=15']), 'monthly-15th-afternoon')
  assert.equal(nameOf('2026-12-25T07:00:00', 960, []), 'dec-25-daytime')
  assert.equal(nameOf('2026-12-01T00:00:00', 1440, ['RRULE:FREQ=DAILY;UNTIL=20261231']), 'daily-all-day')
  assert.equal(nameOf('2026-12-01T00:00:00', 120, ['RRULE:FREQ=DAILY;INTERVAL=2']), 'repeating-night')
  // (16:00 in Warsaw is evening there, afternoon in UTC)
  assert.equal(nameOf('2026-12-01T18:00:00', 60, ['RRULE:FREQ=DAILY'], 'Europe/Warsaw'), 'daily-evening')
})

test('a name another schedule has: the first free number after it', () => {
  assert.equal(getUniqueName('daily-evening', []), 'daily-evening')
  assert.equal(getUniqueName('daily-evening', ['daily-evening']), 'daily-evening-2')
  assert.equal(getUniqueName('daily-evening', ['daily-evening', 'daily-evening-2']), 'daily-evening-3')
})
