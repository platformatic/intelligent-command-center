'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DateTime } = require('luxon')
const {
  getScheduleOccurrenceStarts,
  getScheduleExpiresAt,
  buildScheduleSlotCandidates
} = require('../../../lib/scheduler/schedule-occurrences')

function getTs (value, timezone = 'UTC') {
  return DateTime.fromISO(value, { zone: timezone }).toMillis()
}

test('intersects multiple RRULEs', () => {
  const schedule = {
    startsAt: new Date(getTs('2026-01-01T10:00:00')),
    timezone: 'UTC',
    rrules: [
      'FREQ=WEEKLY;BYDAY=MO',
      'FREQ=MONTHLY;BYMONTHDAY=15'
    ]
  }

  const occurrences = getScheduleOccurrenceStarts(
    schedule,
    getTs('2026-01-01T00:00:00'),
    getTs('2027-01-01T00:00:00')
  )

  assert.deepEqual(
    occurrences.map((timestamp) => new Date(timestamp).toISOString()),
    ['2026-06-15T10:00:00.000Z']
  )
})

test('keeps the local occurrence time across DST', () => {
  const timezone = 'Europe/Berlin'
  const schedule = {
    startsAt: new Date(getTs('2026-03-23T09:00:00', timezone)),
    timezone,
    rrules: ['FREQ=WEEKLY;BYDAY=MO']
  }

  const occurrences = getScheduleOccurrenceStarts(
    schedule,
    getTs('2026-03-22T00:00:00', timezone),
    getTs('2026-04-07T00:00:00', timezone)
  )
  const localTimes = occurrences.map((timestamp) => {
    return DateTime.fromMillis(timestamp, { zone: timezone }).toFormat('yyyy-MM-dd HH:mm ZZZ')
  })

  assert.deepEqual(localTimes, [
    '2026-03-23 09:00 +0100',
    '2026-03-30 09:00 +0200',
    '2026-04-06 09:00 +0200'
  ])
})

test('calculates expiresAt for one-shot, finite and infinite schedules', () => {
  const oneShotExpiresAt = getScheduleExpiresAt({
    startsAt: '2026-01-01T10:00:00.000Z',
    durationMinutes: 60,
    timezone: 'UTC'
  })
  const finiteExpiresAt = getScheduleExpiresAt({
    startsAt: '2026-01-01T10:00:00.000Z',
    durationMinutes: 60,
    timezone: 'UTC',
    rrules: ['FREQ=DAILY;COUNT=3']
  })
  const infiniteExpiresAt = getScheduleExpiresAt({
    startsAt: '2026-01-01T10:00:00.000Z',
    durationMinutes: 60,
    timezone: 'UTC',
    rrules: ['FREQ=DAILY']
  })

  assert.equal(oneShotExpiresAt.toISOString(), '2026-01-01T11:00:00.000Z')
  assert.equal(finiteExpiresAt.toISOString(), '2026-01-03T11:00:00.000Z')
  assert.equal(infiniteExpiresAt, null)
})

test('splits a schedule occurrence into time-window candidates', () => {
  const schedule = {
    id: 'schedule-a',
    applicationId: 'application-a',
    startsAt: '2026-01-01T10:00:00.000Z',
    durationMinutes: 15,
    timezone: 'UTC',
    rrules: [],
    expiresAt: '2026-01-01T10:15:00.000Z',
    minPods: 4,
    priority: 20,
    keys: []
  }

  const candidates = buildScheduleSlotCandidates(
    schedule,
    getTs('2026-01-01T00:00:00'),
    getTs('2026-01-02T00:00:00'),
    5
  )

  assert.deepEqual(candidates.map((candidate) => candidate.slotStart), [
    getTs('2026-01-01T10:00:00'),
    getTs('2026-01-01T10:05:00'),
    getTs('2026-01-01T10:10:00')
  ])
})

test('bounds RRULE expansion', () => {
  const schedule = {
    startsAt: '2026-01-01T00:00:00.000Z',
    timezone: 'UTC',
    rrules: ['FREQ=SECONDLY']
  }

  assert.throws(() => {
    getScheduleOccurrenceStarts(
      schedule,
      getTs('2026-01-01T00:00:00'),
      getTs('2026-01-02T00:00:00')
    )
  }, /more than 10000 occurrences/)
})
