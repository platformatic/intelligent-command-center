'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DateTime } = require('luxon')
const {
  buildScheduleFromSuggestion,
  buildSuggestionScheduleOperations
} = require('../../../lib/planner/suggestion-applier')

const toTs = (iso) => DateTime.fromISO(iso, { zone: 'UTC' }).toMillis()

// The frontend's planner/scheduleOperations.test.js fixtures and buildScheduleFromSuggestion cases,
// kept the same so the scaler applies a suggestion as the UI does
const schedule = {
  id: 'A',
  source: 'user',
  pods: 10,
  start: '2026-12-01T07:00:00',
  end: '2026-12-01T16:00:00',
  durationMinutes: 540,
  timeZone: 'UTC',
  recurrence: ['RRULE:FREQ=DAILY']
}
const dailyStretch = {
  start: '2026-11-02T07:00:00',
  end: '2026-11-02T16:00:00',
  timeZone: 'UTC',
  recurrence: ['RRULE:FREQ=DAILY'],
  pods: 10,
  confidence: 'high',
  priority: 0
}
const fridayStretch = {
  start: '2026-11-06T13:00:00',
  end: '2026-11-06T15:00:00',
  timeZone: 'UTC',
  recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR'],
  pods: 12,
  confidence: 'high',
  priority: 10
}
const appliedFridaySchedule = {
  ...schedule,
  id: 'F',
  source: 'suggestion',
  pods: 12,
  start: '2026-12-04T13:00:00',
  end: '2026-12-04T15:00:00',
  durationMinutes: 120,
  position: 1,
  recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR']
}

test('a suggestion as a schedule: from its occurrence running now or next, every day (no exceptions)', () => {
  const now = toTs('2026-12-15T20:00:00')

  const suggestedSchedule = buildScheduleFromSuggestion({
    suggestionStretch: dailyStretch,
    now
  })
  assert.deepEqual(suggestedSchedule, {
    source: 'suggestion',
    timeZone: 'UTC',
    start: '2026-12-16T07:00:00',
    end: '2026-12-16T16:00:00',
    recurrence: ['RRULE:FREQ=DAILY'],
    pods: 10
  })
})

test('a suggestion running now starts at its own start', () => {
  const now = toTs('2026-12-15T10:00:00')
  const fridaySchedule = buildScheduleFromSuggestion({
    suggestionStretch: fridayStretch,
    now
  })
  assert.equal(fridaySchedule.start, '2026-12-18T13:00:00')

  const dailySchedule = buildScheduleFromSuggestion({
    suggestionStretch: dailyStretch,
    now
  })
  assert.equal(dailySchedule.start, '2026-12-15T07:00:00')
})

// (the ops' short form: a create's pods and hours, a delete; every create placed as a suggestion
// applied)
function describeOperations (scheduleOperations) {
  return scheduleOperations.map(({ op, schedule, id, placement }) => {
    if (op === 'delete') return `delete ${id}`
    assert.equal(placement, 'suggestion')
    return `create ${schedule.pods} ${schedule.start.slice(11, 16)}–${schedule.end.slice(11, 16)}`
  })
}

test('auto-apply does not depend on the day: on a Friday the every-day stretch is applied whole', () => {
  const fridayMorning = toTs('2026-12-18T05:00:00')
  const mondayMorning = toTs('2026-12-14T05:00:00')

  for (const now of [fridayMorning, mondayMorning]) {
    const scheduleOperations = buildSuggestionScheduleOperations({
      suggestionStretches: [fridayStretch, dailyStretch],
      schedules: [],
      now
    })
    assert.deepEqual(describeOperations(scheduleOperations).slice(0, 1), ['create 10 07:00–16:00'])
  }
})

test('an applied suggestion exactly matching a stretch is kept, applied since an earlier day too', () => {
  const appliedDailySchedule = { ...schedule, source: 'suggestion', position: 2 }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [fridayStretch, dailyStretch],
    schedules: [appliedFridaySchedule, appliedDailySchedule],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(scheduleOperations, [])
})

test('an applied suggestion with other pods: replaced; fewer pods too', () => {
  for (const pods of [12, 4]) {
    const appliedSchedule = { ...schedule, source: 'suggestion', pods, position: 1 }

    const scheduleOperations = buildSuggestionScheduleOperations({
      suggestionStretches: [dailyStretch],
      schedules: [appliedSchedule],
      now: toTs('2026-12-15T20:00:00')
    })
    assert.deepEqual(describeOperations(scheduleOperations), ['delete A', 'create 10 07:00–16:00'])
  }
})

test('a partly applied suggestion is replaced by it whole; a user\'s own schedule is never changed', () => {
  const morningSchedule = {
    ...schedule,
    source: 'suggestion',
    position: 1,
    end: '2026-12-01T12:00:00',
    durationMinutes: 300
  }
  const userSchedule = { ...schedule, id: 'U', source: 'user', pods: 3, position: 2 }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [dailyStretch],
    schedules: [morningSchedule, userSchedule],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(describeOperations(scheduleOperations), ['delete A', 'create 10 07:00–16:00'])
})

test('an applied suggestion\'s parts past midnight are replaced by the stretch whole', () => {
  const fridayNightStretch = { ...fridayStretch, start: '2026-11-06T22:00:00', end: '2026-11-07T02:00:00' }
  const appliedFridayNightSchedule = {
    ...appliedFridaySchedule,
    start: '2026-12-04T22:00:00',
    end: '2026-12-05T00:00:00'
  }
  const appliedSaturdayPart = {
    ...appliedFridayNightSchedule,
    id: 'S',
    start: '2026-12-05T00:00:00',
    end: '2026-12-05T02:00:00',
    position: 2,
    recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SA']
  }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [fridayNightStretch],
    schedules: [appliedFridayNightSchedule, appliedSaturdayPart],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(describeOperations(scheduleOperations), ['delete F', 'delete S', 'create 12 22:00–02:00'])
})

test('an applied suggestion with an excluded day, a last day or a later start is replaced', () => {
  const changedSchedules = [
    { ...appliedFridaySchedule, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR', 'EXDATE:20261218T130000'] },
    { ...appliedFridaySchedule, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL=20270131T235959'] },
    { ...appliedFridaySchedule, start: '2027-01-08T13:00:00', end: '2027-01-08T15:00:00' }
  ]
  for (const changedSchedule of changedSchedules) {
    const scheduleOperations = buildSuggestionScheduleOperations({
      suggestionStretches: [fridayStretch],
      schedules: [changedSchedule],
      now: toTs('2026-12-15T20:00:00')
    })
    assert.deepEqual(describeOperations(scheduleOperations), ['delete F', 'create 12 13:00–15:00'])
  }
})

test('an applied suggestion no stretch matches is deleted; the user\'s own stay', () => {
  const appliedDailySchedule = { ...schedule, source: 'suggestion', position: 3 }
  const userFridaySchedule = { ...appliedFridaySchedule, id: 'U', source: 'user', position: 2 }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [],
    schedules: [appliedFridaySchedule, userFridaySchedule, appliedDailySchedule],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(describeOperations(scheduleOperations), ['delete F', 'delete A'])
})

test('two applied suggestions matching one stretch: one kept, the other deleted', () => {
  const duplicateSchedule = { ...appliedFridaySchedule, id: 'D', position: 2 }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [fridayStretch],
    schedules: [appliedFridaySchedule, duplicateSchedule],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(describeOperations(scheduleOperations), ['delete D'])
})

test('applying every stretch: every-day ones first, each placed as a suggestion applied', () => {
  const userSchedule = { ...schedule, id: 'U', pods: 2, position: 1 }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [fridayStretch, dailyStretch],
    schedules: [userSchedule],
    now: toTs('2026-12-15T20:00:00')
  })
  assert.deepEqual(describeOperations(scheduleOperations), [
    'create 10 07:00–16:00',
    'create 12 13:00–15:00'
  ])
  assert.equal(scheduleOperations[0].schedule.start, '2026-12-16T07:00:00')
  assert.equal(scheduleOperations[1].schedule.start, '2026-12-18T13:00:00')
})

test('a stretch starting on a clock change day lasts its local-time hours every day', () => {
  // 28 March 2027: Berlin skips 02:00–03:00, so 00:00–06:00 that day is 5 hours
  const nightStretch = {
    ...dailyStretch,
    timeZone: 'Europe/Berlin',
    start: '2027-03-28T00:00:00',
    end: '2027-03-28T06:00:00'
  }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [nightStretch],
    schedules: [],
    now: DateTime.fromISO('2027-04-01T00:00:00', { zone: 'Europe/Berlin' }).toMillis()
  })
  assert.deepEqual(scheduleOperations.map(({ schedule }) => [schedule.start, schedule.end]), [
    ['2027-04-01T00:00:00', '2027-04-01T06:00:00']
  ])
})

test('a stretch starting in an hour a clock change skips keeps its hours', () => {
  const nightStretch = {
    ...dailyStretch,
    timeZone: 'Europe/Berlin',
    start: '2027-03-01T02:00:00',
    end: '2027-03-01T04:00:00'
  }

  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches: [nightStretch],
    schedules: [],
    now: DateTime.fromISO('2027-03-28T00:05:00', { zone: 'Europe/Berlin' }).toMillis()
  })
  assert.deepEqual(describeOperations(scheduleOperations), ['create 10 02:00–04:00'])
})

test('nothing left to apply: decided fast for a day of stretches and weekday deviations', () => {
  const day = DateTime.fromISO('2026-11-02T00:00:00', { zone: 'UTC' })
  const suggestionStretches = []
  for (let hour = 0; hour < 24; hour++) {
    const start = day.plus({ hours: hour }).toFormat("yyyy-MM-dd'T'HH:mm:ss")
    const end = day.plus({ hours: hour + 1 }).toFormat("yyyy-MM-dd'T'HH:mm:ss")
    suggestionStretches.push({ ...dailyStretch, start, end, pods: 2 + hour % 5 })
  }
  for (const [dayIndex, ruleDay] of ['MO', 'TU', 'WE', 'TH', 'FR'].entries()) {
    for (let hour = 9; hour < 17; hour += 2) {
      const stretchStart = day.plus({ days: dayIndex, hours: hour })
      const start = stretchStart.toFormat("yyyy-MM-dd'T'HH:mm:ss")
      const end = stretchStart.plus({ hours: 2 }).toFormat("yyyy-MM-dd'T'HH:mm:ss")
      const recurrence = [`RRULE:FREQ=WEEKLY;BYDAY=${ruleDay}`]
      suggestionStretches.push({ ...fridayStretch, start, end, recurrence, pods: 8 + hour % 3 })
    }
  }
  const now = toTs('2026-12-15T20:00:00')
  const scheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches,
    schedules: [],
    now
  })
  const appliedSchedules = []
  for (const { op, schedule: appliedSchedule } of scheduleOperations) {
    if (op !== 'create') continue
    appliedSchedules.push({
      ...appliedSchedule,
      id: `S${appliedSchedules.length}`,
      position: appliedSchedules.length + 1
    })
  }

  const startTs = performance.now()
  const noScheduleOperations = buildSuggestionScheduleOperations({
    suggestionStretches,
    schedules: appliedSchedules,
    now
  })
  const elapsedMs = performance.now() - startTs

  assert.deepEqual(noScheduleOperations, [])
  assert.ok(elapsedMs < 500, `took ${elapsedMs} ms`)
})
