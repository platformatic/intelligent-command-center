'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServerWithPlugins } = require('../helper')
const { buildScheduleRow, formatSchedule } = require('../../plugins/planner/schedule-rows')

const planConfig = { clusterTimeZone: 'UTC', timeWindowMinutes: 60 }

test('buildScheduleRow: duration from end − start, cluster timezone by default, no end for an unbounded rule', () => {
  const scheduleRow = buildScheduleRow({
    start: '2026-12-18T07:00:00',
    end: '2026-12-18T16:00:00',
    recurrence: ['RRULE:FREQ=DAILY'],
    pods: 10
  }, planConfig)

  assert.deepEqual(scheduleRow, {
    name: null,
    start: '2026-12-18T07:00:00',
    durationMinutes: 540,
    timeZone: 'UTC',
    recurrence: ['RRULE:FREQ=DAILY'],
    pods: 10,
    endsAt: null
  })
})

test('buildScheduleRow: endsAt is the end of the last occurrence', () => {
  const scheduleRow = buildScheduleRow({
    start: '2026-12-18T07:00:00',
    end: '2026-12-18T16:00:00',
    recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261220T235959'],
    pods: 10
  }, planConfig)

  assert.equal(scheduleRow.endsAt.toISOString(), '2026-12-20T16:00:00.000Z')
})

test('buildScheduleRow: UNTIL is local in the schedule\'s timezone; a date-only UNTIL includes its day', () => {
  const body = { timeZone: 'Europe/Kyiv', start: '2026-12-18T07:00:00', end: '2026-12-18T16:00:00', pods: 10 }

  const untilRecurrence = ['RRULE:FREQ=DAILY;UNTIL=20261220T070000']
  const untilScheduleRow = buildScheduleRow({ ...body, recurrence: untilRecurrence }, planConfig)
  assert.equal(untilScheduleRow.endsAt.toISOString(), '2026-12-20T14:00:00.000Z')

  const dateOnlyScheduleRow = buildScheduleRow({ ...body, recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261220'] }, planConfig)
  assert.deepEqual(dateOnlyScheduleRow.recurrence, ['RRULE:FREQ=DAILY;UNTIL=20261220T235959'])
  assert.equal(dateOnlyScheduleRow.endsAt.toISOString(), '2026-12-20T14:00:00.000Z')
})

test('buildScheduleRow: a counted rule ends at its last occurrence, EXDATE removing one', () => {
  const body = { start: '2026-12-18T07:00:00', end: '2026-12-18T16:00:00', pods: 10 }

  const countedScheduleRow = buildScheduleRow({ ...body, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] }, planConfig)
  assert.equal(countedScheduleRow.endsAt.toISOString(), '2027-01-01T16:00:00.000Z')

  const exdateScheduleRow = buildScheduleRow({
    ...body,
    recurrence: ['RRULE:FREQ=DAILY;COUNT=3', 'EXDATE:20261220T070000']
  }, planConfig)
  assert.equal(exdateScheduleRow.endsAt.toISOString(), '2026-12-19T16:00:00.000Z')
})

test('buildScheduleRow writes local times with seconds', () => {
  const scheduleRow = buildScheduleRow({
    start: '2026-12-18T07:00',
    end: '2026-12-18T16:00',
    pods: 10
  }, planConfig)
  assert.equal(scheduleRow.start, '2026-12-18T07:00:00')
})

test('buildScheduleRow refuses an occurrence a clock change moves off the cluster\'s time windows', () => {
  // Lord Howe Island is UTC+11 in December and UTC+10:30 from April.
  const lordHowePlanConfig = { clusterTimeZone: 'Australia/Lord_Howe', timeWindowMinutes: 60 }
  const body = { timeZone: 'UTC', start: '2026-12-18T13:00:00', end: '2026-12-18T14:00:00', pods: 4 }

  assert.ok(buildScheduleRow(body, lordHowePlanConfig))
  assert.throws(
    () => buildScheduleRow({ ...body, recurrence: ['RRULE:FREQ=DAILY'] }, lordHowePlanConfig),
    { code: 'PLT_SCALER_SCHEDULE_INVALID_TIME' }
  )
})

test('buildScheduleRow: a one-off schedule ends after its only occurrence', () => {
  const oneOffSchedule = { start: '2026-12-18T07:00:00', end: '2026-12-18T09:00:00', pods: 4 }
  const scheduleRow = buildScheduleRow(oneOffSchedule, planConfig)
  assert.equal(scheduleRow.endsAt.toISOString(), '2026-12-18T09:00:00.000Z')
})

test('buildScheduleRow refuses an end not after the start', () => {
  assert.throws(
    () => buildScheduleRow({ start: '2026-12-18T07:00:00', end: '2026-12-18T07:00:00', pods: 4 }, planConfig),
    { code: 'PLT_SCALER_SCHEDULE_INVALID_TIME' }
  )
})

test('buildScheduleRow refuses a start off the cluster\'s time windows (a half-hour timezone)', () => {
  assert.throws(
    () => buildScheduleRow({ timeZone: 'Asia/Kolkata', start: '2026-12-18T09:00:00', end: '2026-12-18T10:00:00', pods: 4 }, planConfig),
    { code: 'PLT_SCALER_SCHEDULE_INVALID_TIME' }
  )
})

test('buildScheduleRow refuses an unknown timezone and a bad recurrence line', () => {
  const body = { start: '2026-12-18T07:00:00', end: '2026-12-18T08:00:00', pods: 4 }
  assert.throws(() => buildScheduleRow({ ...body, timeZone: 'Mars/Base' }, planConfig), { code: 'PLT_SCALER_SCHEDULE_INVALID_TIMEZONE' })
  assert.throws(() => buildScheduleRow({ ...body, recurrence: ['RRULE:FREQ=HOURLY'] }, planConfig), { code: 'PLT_SCALER_SCHEDULE_INVALID_RECURRENCE' })
  assert.throws(() => buildScheduleRow({ ...body, recurrence: ['RDATE:20261219T070000'] }, planConfig), { code: 'PLT_SCALER_SCHEDULE_INVALID_RECURRENCE' })
})

test('buildScheduleRow refuses recurrence lines rrule.js would misread', () => {
  const body = { start: '2026-12-18T07:00:00', end: '2026-12-18T08:00:00', pods: 4 }
  const refusedRecurrences = [
    ['RRULE:FREQ=DAILY;UNTIL=20261220T070000Z'],
    ['RRULE:FREQ=DAILY', 'EXDATE:20261219T070000Z'],
    ['RRULE:FREQ=DAILY', 'EXDATE;TZID=Europe/Kyiv:20261219T070000'],
    ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20261219'],
    ['EXDATE:20261219T070000'],
    ['RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY'],
    ['RRULE:FREQ=DAILY;BYHOUR=9'],
    ['RRULE:FREQ=DAILY;COUNT=3;UNTIL=20261220T070000'],
    ['RRULE:FREQ=DAILY;UNTIL=20261201T070000'],
    ['RRULE:FREQ=DAILY;COUNT=1001'],
    ['RRULE:FREQ=DAILY;UNTIL=20361219T070000'],
    ['RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'],
    ['RRULE:FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYMONTHDAY=29'],
    ['RRULE:FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO']
  ]
  for (const recurrence of refusedRecurrences) {
    assert.throws(
      () => buildScheduleRow({ ...body, recurrence }, planConfig),
      { code: 'PLT_SCALER_SCHEDULE_INVALID_RECURRENCE' },
      recurrence.join(', ')
    )
  }
})

// Some of these made rrule.js loop forever or for seconds.
test('buildScheduleRow refuses recurrence numbers and weekdays out of range at once', () => {
  const body = { start: '2026-12-18T07:00:00', end: '2026-12-18T16:00:00', pods: 4 }
  const refusedRules = [
    'FREQ=DAILY;INTERVAL=-1',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;INTERVAL=1.5',
    'FREQ=DAILY;INTERVAL=abc',
    'FREQ=DAILY;INTERVAL=',
    'FREQ=DAILY;INTERVAL=1001',
    'FREQ=DAILY;COUNT=-1',
    'FREQ=DAILY;COUNT=0',
    'FREQ=DAILY;COUNT=abc',
    'FREQ=DAILY;BYMONTH=13',
    'FREQ=DAILY;BYMONTH=0',
    'FREQ=DAILY;BYMONTH=1,13',
    'FREQ=DAILY;BYMONTHDAY=0',
    'FREQ=DAILY;BYMONTHDAY=32',
    'FREQ=DAILY;BYMONTHDAY=1,abc',
    'FREQ=WEEKLY;BYDAY=XX',
    'FREQ=WEEKLY;BYDAY=MO,XX'
  ]
  const startedAt = performance.now()
  for (const rule of refusedRules) {
    const recurrence = [`RRULE:${rule}`]
    const refusal = { code: 'PLT_SCALER_SCHEDULE_INVALID_RECURRENCE' }
    assert.throws(() => buildScheduleRow({ ...body, recurrence }, planConfig), refusal, rule)
  }
  assert.ok(performance.now() - startedAt < 1000)
})

test('buildScheduleRow accepts the numbers at their limits', () => {
  const body = { start: '2026-12-31T07:00:00', end: '2026-12-31T16:00:00', pods: 4 }
  const acceptedRules = [
    'FREQ=DAILY;INTERVAL=1000',
    'FREQ=DAILY;COUNT=1000',
    'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=31',
    'FREQ=MONTHLY;BYMONTHDAY=1,-1'
  ]
  for (const rule of acceptedRules) {
    const recurrence = [`RRULE:${rule}`]
    const scheduleRow = buildScheduleRow({ ...body, recurrence }, planConfig)
    assert.deepEqual(scheduleRow.recurrence, recurrence)
  }
})

test('buildScheduleRow: a duration is local-time minutes, also from a clock change day', () => {
  const berlinPlanConfig = { clusterTimeZone: 'Europe/Berlin', timeWindowMinutes: 60 }
  // 28 March 2027: Berlin skips 02:00–03:00; 25 October 2026: it repeats 02:00–03:00.
  const springScheduleRow = buildScheduleRow({
    start: '2027-03-28T00:00:00',
    end: '2027-03-28T06:00:00',
    recurrence: ['RRULE:FREQ=DAILY;COUNT=2'],
    pods: 4
  }, berlinPlanConfig)
  const autumnScheduleRow = buildScheduleRow({
    start: '2026-10-25T00:00:00',
    end: '2026-10-26T00:00:00',
    recurrence: ['RRULE:FREQ=DAILY;COUNT=2'],
    pods: 4
  }, berlinPlanConfig)

  assert.equal(springScheduleRow.durationMinutes, 360)
  assert.equal(springScheduleRow.endsAt.toISOString(), '2027-03-29T04:00:00.000Z')
  assert.equal(formatSchedule(springScheduleRow).end, '2027-03-28T06:00:00')
  assert.equal(autumnScheduleRow.durationMinutes, 1440)
  assert.equal(autumnScheduleRow.endsAt.toISOString(), '2026-10-26T23:00:00.000Z')
  assert.equal(formatSchedule(autumnScheduleRow).end, '2026-10-26T00:00:00')
})

test('formatSchedule gives the end back as the local time after the duration', () => {
  const scheduleRow = {
    id: 'e1',
    applicationId: 'a1',
    name: 'daily-daytime',
    pods: 10,
    position: 2,
    source: 'suggestion',
    start: '2026-12-18T07:00:00',
    durationMinutes: 540,
    timeZone: 'Europe/Kyiv',
    recurrence: ['RRULE:FREQ=DAILY'],
    endsAt: null
  }

  assert.deepEqual(formatSchedule(scheduleRow), {
    id: 'e1',
    name: 'daily-daytime',
    timeZone: 'Europe/Kyiv',
    start: '2026-12-18T07:00:00',
    end: '2026-12-18T16:00:00',
    recurrence: ['RRULE:FREQ=DAILY'],
    pods: 10,
    position: 2,
    source: 'suggestion'
  })
})

test('a built row saved and read back is the same schedule', async (t) => {
  const app = await buildServerWithPlugins(t, {}, [])
  const { entities } = app.platformatic
  const applicationId = randomUUID()
  const schedule = {
    timeZone: 'Europe/Kyiv',
    start: '2026-12-18T07:00:00',
    end: '2026-12-18T16:00:00',
    recurrence: ['RRULE:FREQ=DAILY'],
    pods: 10
  }
  const scheduleRow = buildScheduleRow(schedule, planConfig)
  const name = 'daily-daytime'

  const scheduleInput = { applicationId, position: 1, ...scheduleRow, name }
  const { id } = await entities.schedule.save({ input: scheduleInput })
  const [savedScheduleRow] = await entities.schedule.find({ where: { id: { eq: id } } })

  // (the source the column's default)
  const expectedSchedule = { id, name, position: 1, source: 'user', ...schedule }
  assert.deepEqual(formatSchedule(savedScheduleRow), expectedSchedule)
})
