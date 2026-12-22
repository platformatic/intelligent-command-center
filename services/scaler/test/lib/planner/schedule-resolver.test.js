'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DateTime } = require('luxon')
const { getOccurrences, resolveTimeWindowWinners } = require('../../../lib/planner/schedule-resolver')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const toTs = (iso, zone) => DateTime.fromISO(iso, { zone }).toMillis()

function buildSchedule (overrides) {
  return {
    id: 'e1',
    pods: 10,
    start: '2026-12-14T07:00:00',
    durationMinutes: 540,
    timeZone: 'Europe/Kyiv',
    recurrence: ['RRULE:FREQ=DAILY'],
    ...overrides
  }
}

function formatOccurrenceStarts (scheduleOccurrences, zone, format = 'yyyy-MM-dd HH:mm') {
  return scheduleOccurrences.map(({ startTs }) => DateTime.fromMillis(startTs, { zone }).toFormat(format))
}

test('getOccurrences expands a daily schedule in its timezone', () => {
  const schedule = buildSchedule()
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Europe/Kyiv')
  const rangeEndTs = rangeStartTs + DAY_MS

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeEndTs)

  assert.deepEqual(scheduleOccurrences, [{
    startTs: toTs('2026-12-18T07:00:00', 'Europe/Kyiv'),
    endTs: toTs('2026-12-18T16:00:00', 'Europe/Kyiv')
  }])
})

test('getOccurrences keeps the local start time across a clock change', () => {
  const schedule = buildSchedule({ start: '2026-03-20T07:00:00', durationMinutes: 60 })
  const rangeStartTs = toTs('2026-03-28T00:00:00', 'Europe/Kyiv')
  const rangeEndTs = toTs('2026-03-31T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeEndTs)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv', 'MM-dd HH:mm'), [
    '03-28 07:00',
    '03-29 07:00',
    '03-30 07:00'
  ])
})

test('getOccurrences honours EXDATE and UNTIL', () => {
  const schedule = buildSchedule({
    recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261220T235959', 'EXDATE:20261219T070000']
  })
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 5 * DAY_MS)

  const occurrenceDays = formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv', 'yyyy-MM-dd')
  assert.deepEqual(occurrenceDays, ['2026-12-18', '2026-12-20'])
})

test('getOccurrences: a daily schedule started a year ago, in another offset', () => {
  const schedule = buildSchedule({ start: '2025-12-04T07:00:00', durationMinutes: 60 })
  const rangeStartTs = toTs('2026-07-01T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 3 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), [
    '2026-07-01 07:00',
    '2026-07-02 07:00',
    '2026-07-03 07:00'
  ])
})

test('getOccurrences: a weekly BYDAY=MO,FR schedule started a year ago on another weekday', () => {
  const schedule = buildSchedule({ start: '2025-12-03T09:00:00', durationMinutes: 60, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,FR'] })
  const rangeStartTs = toTs('2026-12-14T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 14 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), [
    '2026-12-14 09:00',
    '2026-12-18 09:00',
    '2026-12-21 09:00',
    '2026-12-25 09:00'
  ])
})

test('getOccurrences: a weekly INTERVAL=2 schedule keeps its weeks', () => {
  const schedule = buildSchedule({
    start: '2025-12-01T09:00:00',
    durationMinutes: 60,
    recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR']
  })
  const rangeStartTs = toTs('2026-12-07T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 22 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), [
    '2026-12-14 09:00',
    '2026-12-18 09:00',
    '2026-12-28 09:00'
  ])
})

test('getOccurrences: a daily INTERVAL=2 schedule keeps its days', () => {
  const schedule = buildSchedule({ start: '2025-12-14T07:00:00', durationMinutes: 60, recurrence: ['RRULE:FREQ=DAILY;INTERVAL=2'] })
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 4 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), ['2026-12-19 07:00', '2026-12-21 07:00'])
})

test('getOccurrences: a COUNT rule ends after its count', () => {
  const schedule = buildSchedule({ start: '2026-11-27T09:00:00', durationMinutes: 60, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] })
  const rangeStartTs = toTs('2026-12-01T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 30 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), ['2026-12-04 09:00', '2026-12-11 09:00'])
})

test('getOccurrences: a monthly schedule started a year ago', () => {
  const schedule = buildSchedule({
    start: '2025-12-15T09:00:00',
    durationMinutes: 60,
    recurrence: ['RRULE:FREQ=MONTHLY']
  })
  const rangeStartTs = toTs('2026-12-01T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 31 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), ['2026-12-15 09:00'])
})

test('getOccurrences keeps an occurrence already running at the range start', () => {
  const schedule = buildSchedule({ start: '2026-12-01T22:00:00', durationMinutes: 240 })
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 3 * HOUR_MS)

  assert.deepEqual(scheduleOccurrences, [{
    startTs: toTs('2026-12-17T22:00:00', 'Europe/Kyiv'),
    endTs: toTs('2026-12-18T02:00:00', 'Europe/Kyiv')
  }])
})

test('getOccurrences: UNTIL ends a rule whose start is long ago', () => {
  const schedule = buildSchedule({
    start: '2025-12-04T07:00:00',
    durationMinutes: 60,
    recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261220T235959']
  })
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 5 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), [
    '2026-12-18 07:00',
    '2026-12-19 07:00',
    '2026-12-20 07:00'
  ])
})

test('getOccurrences: a weekly INTERVAL=2 schedule with WKST=SU keeps its Sunday-based weeks', () => {
  const schedule = buildSchedule({
    start: '2025-11-30T09:00:00',
    durationMinutes: 60,
    recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU']
  })
  const rangeStartTs = toTs('2026-12-07T00:00:00', 'Europe/Kyiv')

  const scheduleOccurrences = getOccurrences(schedule, rangeStartTs, rangeStartTs + 22 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(scheduleOccurrences, 'Europe/Kyiv'), [
    '2026-12-13 09:00',
    '2026-12-14 09:00',
    '2026-12-27 09:00',
    '2026-12-28 09:00'
  ])
})

test('getOccurrences: a start in a skipped hour moves forward by the gap; a repeated hour is its first instant', () => {
  const schedule = buildSchedule({ start: '2026-03-01T03:30:00', durationMinutes: 30 })
  const springRangeStartTs = toTs('2026-03-28T00:00:00', 'Europe/Kyiv')
  const autumnRangeStartTs = toTs('2026-10-24T00:00:00', 'Europe/Kyiv')

  const springOccurrences = getOccurrences(schedule, springRangeStartTs, springRangeStartTs + 3 * DAY_MS)
  const autumnOccurrences = getOccurrences(schedule, autumnRangeStartTs, autumnRangeStartTs + 3 * DAY_MS)

  assert.deepEqual(formatOccurrenceStarts(springOccurrences, 'Europe/Kyiv', 'MM-dd HH:mm ZZ'), [
    '03-28 03:30 +02:00',
    '03-29 04:30 +03:00',
    '03-30 03:30 +03:00'
  ])
  assert.deepEqual(formatOccurrenceStarts(autumnOccurrences, 'Europe/Kyiv', 'MM-dd HH:mm ZZ'), [
    '10-24 03:30 +03:00',
    '10-25 03:30 +03:00',
    '10-26 03:30 +02:00'
  ])
})

test('getOccurrences: an occurrence ends at its local end, on a clock change too', () => {
  const schedule = buildSchedule({ start: '2026-03-01T00:00:00', durationMinutes: 360 })
  const springStartTs = toTs('2026-03-29T00:00:00', 'Europe/Kyiv')
  const autumnStartTs = toTs('2026-10-25T00:00:00', 'Europe/Kyiv')

  const [springOccurrence] = getOccurrences(schedule, springStartTs, springStartTs + 1)
  const [autumnOccurrence] = getOccurrences(schedule, autumnStartTs, autumnStartTs + 1)

  assert.deepEqual(springOccurrence, { startTs: springStartTs, endTs: springStartTs + 5 * HOUR_MS })
  assert.deepEqual(autumnOccurrence, { startTs: autumnStartTs, endTs: autumnStartTs + 7 * HOUR_MS })
})

test('resolveTimeWindowWinners: higher priority wins (position, 1 the top), then more pods', () => {
  const dailySchedule = buildSchedule({ id: 'daily', pods: 10, position: 3 })
  const saleSchedule = buildSchedule({ id: 'sale', pods: 6, position: 1, start: '2026-12-18T10:00:00', durationMinutes: 120, recurrence: [] })
  const ownSchedule = buildSchedule({ id: 'own', pods: 8, position: 2, start: '2026-12-18T09:00:00', durationMinutes: 180, recurrence: [] })
  const rangeStartTs = toTs('2026-12-18T09:00:00', 'Europe/Kyiv')

  const timeWindowWinners = resolveTimeWindowWinners({
    schedules: [dailySchedule, saleSchedule, ownSchedule],
    rangeStartTs,
    rangeEndTs: rangeStartTs + 3 * HOUR_MS,
    timeWindowMinutes: 60
  })

  assert.deepEqual([...timeWindowWinners.values()].map(({ scheduleId, pods }) => `${scheduleId}:${pods}`), [
    'own:8',
    'sale:6',
    'sale:6'
  ])
})

test('resolveTimeWindowWinners: the same position → the most pods', () => {
  const lowSchedule = buildSchedule({ id: 'low', pods: 3 })
  const highSchedule = buildSchedule({ id: 'high', pods: 12 })
  const rangeStartTs = toTs('2026-12-18T07:00:00', 'Europe/Kyiv')

  const timeWindowWinners = resolveTimeWindowWinners({
    schedules: [lowSchedule, highSchedule],
    rangeStartTs,
    rangeEndTs: rangeStartTs + HOUR_MS,
    timeWindowMinutes: 60
  })

  assert.equal(timeWindowWinners.get(rangeStartTs).scheduleId, 'high')
})

test('resolveTimeWindowWinners: equal positions and pods → the lower id, whatever the order', () => {
  const firstSchedule = buildSchedule({ id: 'a' })
  const secondSchedule = buildSchedule({ id: 'b' })
  const rangeStartTs = toTs('2026-12-18T07:00:00', 'Europe/Kyiv')
  const resolveWinnerScheduleId = (schedules) => resolveTimeWindowWinners({
    schedules,
    rangeStartTs,
    rangeEndTs: rangeStartTs + HOUR_MS,
    timeWindowMinutes: 60
  }).get(rangeStartTs).scheduleId

  assert.equal(resolveWinnerScheduleId([firstSchedule, secondSchedule]), 'a')
  assert.equal(resolveWinnerScheduleId([secondSchedule, firstSchedule]), 'a')
})

test('resolveTimeWindowWinners: a window no schedule covers has no winner', () => {
  const rangeStartTs = toTs('2026-12-18T03:00:00', 'Europe/Kyiv')

  const timeWindowWinners = resolveTimeWindowWinners({
    schedules: [buildSchedule()],
    rangeStartTs,
    rangeEndTs: rangeStartTs + HOUR_MS,
    timeWindowMinutes: 60
  })

  assert.equal(timeWindowWinners.has(rangeStartTs), false)
})

test('resolveTimeWindowWinners counts windows from the range start, not from UTC hours', () => {
  const schedule = buildSchedule({ start: '2026-12-18T07:00:00', durationMinutes: 120, timeZone: 'Asia/Kolkata', recurrence: [] })
  const rangeStartTs = toTs('2026-12-18T00:00:00', 'Asia/Kolkata')

  const timeWindowWinners = resolveTimeWindowWinners({
    schedules: [schedule],
    rangeStartTs,
    rangeEndTs: rangeStartTs + DAY_MS,
    timeWindowMinutes: 60
  })

  assert.deepEqual(
    [...timeWindowWinners.keys()].map((ts) => DateTime.fromMillis(ts, { zone: 'Asia/Kolkata' }).toFormat('HH:mm')),
    ['07:00', '08:00']
  )
})
