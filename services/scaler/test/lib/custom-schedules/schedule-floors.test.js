'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scheduleFloors } = require('../../../lib/custom-schedules/schedule-floors')

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const H0 = Date.UTC(2026, 7, 3) // Monday 2026-08-03, horizon start
const range = { horizonStartMs: H0, horizonEndMs: H0 + 14 * DAY, windowMs: HOUR }
const weekly = {
  id: 's1',
  dtstart: new Date(Date.UTC(2026, 7, 3, 14)),
  dtend: new Date(Date.UTC(2026, 7, 3, 16)),
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  timezone: 'UTC',
  minPods: 10
}

test('weekly 2h event → two slots per firing Monday', () => {
  const floors = scheduleFloors({ schedules: [weekly], ...range })
  assert.equal(floors.length, 4) // 2 Mondays × 2 slots
  assert.deepEqual(floors.map((f) => f.slotStart),
    [Date.UTC(2026, 7, 3, 14), Date.UTC(2026, 7, 3, 15),
      Date.UTC(2026, 7, 10, 14), Date.UTC(2026, 7, 10, 15)])
  assert.ok(floors.every((f) => f.value === 10 && f.scheduleId === 's1' && f.slotEnd === f.slotStart + HOUR))
})

test('one-shot (null rrule) fires exactly once, only if inside the horizon', () => {
  const oneShot = { ...weekly, rrule: null }
  assert.equal(scheduleFloors({ schedules: [oneShot], ...range }).length, 2)
  const past = { ...oneShot, dtstart: new Date(H0 - 7 * DAY), dtend: new Date(H0 - 7 * DAY + HOUR) }
  assert.equal(scheduleFloors({ schedules: [past], ...range }).length, 0)
})

test('overlapping schedules resolve by max per slot', () => {
  const daily = { ...weekly, id: 's2', rrule: 'FREQ=DAILY', minPods: 4 }
  const floors = scheduleFloors({ schedules: [weekly, daily], ...range })
  const monday14 = floors.find((f) => f.slotStart === Date.UTC(2026, 7, 3, 14))
  assert.equal(monday14.value, 10)
  assert.equal(monday14.scheduleId, 's1')
  const tuesday14 = floors.find((f) => f.slotStart === Date.UTC(2026, 7, 4, 14))
  assert.equal(tuesday14.value, 4)
})

test('UNTIL inside the rrule ends the recurrence', () => {
  const ending = { ...weekly, rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260805T000000Z' }
  assert.equal(scheduleFloors({ schedules: [ending], ...range }).length, 2) // first Monday only
})

test('Berlin wall clock holds across the DST fall-back', () => {
  // 14:00 Berlin daily; Oct 25 2026 is the CEST→CET switch: 12:00Z before, 13:00Z after.
  const berlin = {
    id: 'b',
    dtstart: new Date(Date.UTC(2026, 9, 24, 12)),
    dtend: new Date(Date.UTC(2026, 9, 24, 13)),
    rrule: 'FREQ=DAILY',
    timezone: 'Europe/Berlin',
    minPods: 3
  }
  const floors = scheduleFloors({
    schedules: [berlin],
    horizonStartMs: Date.UTC(2026, 9, 24),
    horizonEndMs: Date.UTC(2026, 9, 27),
    windowMs: HOUR
  })
  assert.deepEqual(floors.map((f) => f.slotStart),
    [Date.UTC(2026, 9, 24, 12), Date.UTC(2026, 9, 25, 13), Date.UTC(2026, 9, 26, 13)])
})
