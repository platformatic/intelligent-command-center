'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  getPlacedPosition,
  buildReSortedPriorities,
  buildSuggestionsUnderUserPriorities
} = require('../../../lib/planner/schedule-priorities')

const DAILY = ['RRULE:FREQ=DAILY']
const FRIDAYS = ['RRULE:FREQ=WEEKLY;BYDAY=FR']

// The priorities' ids, top first, after `schedule` is made where its `placement` puts it
function placeSchedule (prioritizedSchedules, schedule, placement) {
  const position = getPlacedPosition(prioritizedSchedules, schedule, placement)
  const placedSchedules = [{ ...schedule, id: 'new', position }]
  for (const prioritizedSchedule of prioritizedSchedules) {
    const priorityPosition = prioritizedSchedule.position
    const placedPosition = priorityPosition + (priorityPosition >= position ? 1 : 0)
    placedSchedules.push({ ...prioritizedSchedule, position: placedPosition })
  }
  return placedSchedules.toSorted((a, b) => a.position - b.position).map(({ id }) => id)
}

test('an every-day suggestion applied is a rule without weekdays; any other is a deviation', () => {
  // (a deviation goes over the applied every-day one, an every-day one under it by its pods)
  const prioritizedSchedules = [
    { id: 'U', pods: 9, position: 1, source: 'user', recurrence: DAILY },
    { id: 'D', pods: 5, position: 2, source: 'suggestion', recurrence: DAILY }
  ]
  const placedPositionByRecurrence = new Map([
    ['RRULE:FREQ=DAILY', 3],
    ['RRULE:FREQ=DAILY;UNTIL=20261231T235959', 3],
    ['RRULE:FREQ=DAILY;BYDAY=MO,TU', 2],
    [FRIDAYS[0], 2]
  ])
  for (const [recurrenceLine, placedPosition] of placedPositionByRecurrence) {
    const schedule = { pods: 1, recurrence: [recurrenceLine] }
    const position = getPlacedPosition(prioritizedSchedules, schedule, 'suggestion')
    assert.equal(position, placedPosition, recurrenceLine)
  }
  const ruleFreeSchedule = { pods: 1, recurrence: [] }
  assert.equal(getPlacedPosition(prioritizedSchedules, ruleFreeSchedule, 'suggestion'), 2)
})

test('top, by its pods, or directly under a schedule', () => {
  const prioritizedSchedules = [
    { id: 'S', pods: 20, position: 1, source: 'user', recurrence: [] },
    { id: 'U', pods: 2, position: 2, source: 'user', recurrence: DAILY }
  ]
  const schedule = { pods: 10, recurrence: DAILY }
  assert.deepEqual(placeSchedule(prioritizedSchedules, schedule, 'top'), ['new', 'S', 'U'])
  assert.deepEqual(placeSchedule(prioritizedSchedules, schedule, 'pods'), ['S', 'new', 'U'])
  const fewPodsSchedule = { pods: 1, recurrence: DAILY }
  assert.deepEqual(placeSchedule(prioritizedSchedules, fewPodsSchedule, { under: 'S' }), [
    'S',
    'new',
    'U'
  ])
})

test('a suggestion applied: under the user\'s schedules, however far ahead they meet it', () => {
  const prioritizedSchedules = [
    { id: 'U', pods: 2, position: 2, source: 'user', recurrence: DAILY },
    { id: 'S', pods: 20, position: 1, source: 'user', recurrence: [] }
  ]
  const manyPodsSchedule = { pods: 10, recurrence: DAILY }
  assert.deepEqual(placeSchedule(prioritizedSchedules, manyPodsSchedule, 'suggestion'), [
    'S',
    'U',
    'new'
  ])
  // (already under them by its pods: there)
  const fewPodsSchedule = { pods: 1, recurrence: DAILY }
  assert.deepEqual(placeSchedule(prioritizedSchedules, fewPodsSchedule, 'suggestion'), [
    'S',
    'U',
    'new'
  ])
})

test('a deviation applied over an every-day one applied under the user\'s, fewer pods too', () => {
  const appliedDaily = { id: 'D', pods: 10, position: 1, source: 'suggestion', recurrence: DAILY }
  assert.deepEqual(placeSchedule([appliedDaily], { pods: 4, recurrence: FRIDAYS }, 'suggestion'), [
    'new',
    'D'
  ])

  const xmas = { id: 'X', pods: 3, position: 1, source: 'user', recurrence: [] }
  const appliedDailyUnderXmas = { ...appliedDaily, position: 2 }
  const xmasPriorities = [xmas, appliedDailyUnderXmas]
  // (made by its pods under the every-day one: moved over it)
  assert.deepEqual(placeSchedule(xmasPriorities, { pods: 4, recurrence: FRIDAYS }, 'suggestion'), [
    'X',
    'new',
    'D'
  ])
  // (made by its pods over the user's: moved under it, still over the every-day one)
  assert.deepEqual(placeSchedule(xmasPriorities, { pods: 12, recurrence: FRIDAYS }, 'suggestion'), [
    'X',
    'new',
    'D'
  ])
})

// (9:00–17:00 UTC from Monday 21 December 2026)
const HOURS = { start: '2026-12-21T09:00:00', durationMinutes: 480, timeZone: 'UTC' }

test('one of some days applied under the user\'s it meets under the every-day one', () => {
  const prioritizedSchedules = [
    { id: 'D', pods: 10, position: 1, source: 'suggestion', recurrence: DAILY, ...HOURS },
    { id: 'U', pods: 3, position: 2, source: 'user', recurrence: DAILY, ...HOURS }
  ]
  const friday = { pods: 4, recurrence: FRIDAYS, ...HOURS }
  assert.deepEqual(placeSchedule(prioritizedSchedules, friday, 'suggestion'), ['D', 'U', 'new'])
})

test('one of some days applied over the every-day one past the user\'s it does not meet', () => {
  // (Mondays' cut with fewer pods under the every-day one, Tuesdays' too)
  const prioritizedSchedules = [
    { id: 'U1', pods: 8, position: 1, source: 'user', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] },
    { id: 'D', pods: 5, position: 2, source: 'suggestion', recurrence: DAILY },
    { id: 'U2', pods: 2, position: 3, source: 'user', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] }
  ].map((prioritizedSchedule) => ({ ...prioritizedSchedule, ...HOURS }))
  const friday = { pods: 3, recurrence: FRIDAYS, ...HOURS }
  assert.deepEqual(placeSchedule(prioritizedSchedules, friday, 'suggestion'), [
    'U1',
    'new',
    'D',
    'U2'
  ])

  // (Fridays' cut under the every-day one: the applied one under it, under the every-day one)
  const fridayCut = { ...prioritizedSchedules[2], id: 'U3', recurrence: FRIDAYS }
  const fridayCutPriorities = [...prioritizedSchedules, { ...fridayCut, position: 4 }]
  assert.deepEqual(placeSchedule(fridayCutPriorities, friday, 'suggestion'), [
    'U1',
    'D',
    'U2',
    'U3',
    'new'
  ])
  // (another every-day one under Fridays' cut: the applied one over it)
  const lowerDaily = { ...prioritizedSchedules[1], id: 'D2', position: 5 }
  assert.deepEqual(placeSchedule([...fridayCutPriorities, lowerDaily], friday, 'suggestion'), [
    'U1',
    'D',
    'U2',
    'U3',
    'new',
    'D2'
  ])
})

test('an every-day one applied under a deviation applied under the user\'s, more pods too', () => {
  const xmas = { id: 'X', pods: 3, position: 1, source: 'user', recurrence: [] }
  const appliedFriday = { id: 'F', pods: 4, position: 2, source: 'suggestion', recurrence: FRIDAYS }
  const fridayPriorities = [xmas, appliedFriday]
  assert.deepEqual(placeSchedule(fridayPriorities, { pods: 8, recurrence: DAILY }, 'suggestion'), [
    'X',
    'F',
    'new'
  ])
  // (under the deviation by its pods: there)
  const appliedDaily = { id: 'D', pods: 10, position: 3, source: 'suggestion', recurrence: DAILY }
  const dailyPriorities = [...fridayPriorities, appliedDaily]
  assert.deepEqual(placeSchedule(dailyPriorities, { pods: 2, recurrence: DAILY }, 'suggestion'), [
    'X',
    'F',
    'D',
    'new'
  ])

  // (the deviation over one of the user's: under the user's)
  const prioritizedSchedules = [
    { ...appliedFriday, position: 1 },
    { ...xmas, position: 2 }
  ]
  const dailySchedule = { pods: 8, recurrence: DAILY }
  assert.deepEqual(placeSchedule(prioritizedSchedules, dailySchedule, 'suggestion'), [
    'F',
    'X',
    'new'
  ])
})

test('every-day and deviation suggestions applied in either order: the deviation over', () => {
  const own = { id: 'U', pods: 10, position: 1, source: 'user', recurrence: DAILY }
  const daily = { pods: 8, source: 'suggestion', recurrence: DAILY }
  const friday = { pods: 4, source: 'suggestion', recurrence: FRIDAYS }
  const dailyFirstPriorities = [own, { ...daily, id: 'D', position: 2 }]
  assert.deepEqual(placeSchedule(dailyFirstPriorities, friday, 'suggestion'), ['U', 'new', 'D'])
  const fridayFirstPriorities = [own, { ...friday, id: 'F', position: 2 }]
  assert.deepEqual(placeSchedule(fridayFirstPriorities, daily, 'suggestion'), ['U', 'F', 'new'])
})

// (Monday 21 December 2026; a schedule 9:00–17:00 UTC on the days given, its place in the
// priorities)
const MONDAY_TS = Date.parse('2026-12-21T00:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000
function buildWeekSchedule (id, position, byDay) {
  const recurrence = [`RRULE:FREQ=WEEKLY;BYDAY=${byDay}`]
  const hours = { start: '2026-12-21T09:00:00', durationMinutes: 480, timeZone: 'UTC' }
  return { id, position, recurrence, ...hours }
}
// (the priority list's day, `dayIndex` days after that Monday)
function getPriorityDay (dayIndex) {
  const priorityDayStartTs = MONDAY_TS + dayIndex * DAY_MS
  const priorityDayEndTs = priorityDayStartTs + DAY_MS
  return { priorityDayStartTs, priorityDayEndTs, nowTs: MONDAY_TS }
}

test('re-sorted: put over one it meets on the list\'s day, under one it meets on another', () => {
  // Fri promo (1), Mon batch (2), Daily (3); Daily put over Fri promo on a Friday
  const prioritizedSchedules = [
    buildWeekSchedule('fri', 1, 'FR'),
    buildWeekSchedule('mon', 2, 'MO'),
    buildWeekSchedule('daily', 3, 'MO,TU,WE,TH,FR,SA,SU')
  ]
  const reSortedIds = buildReSortedPriorities({
    prioritizedSchedules,
    orderedIds: ['daily', 'fri'],
    ...getPriorityDay(4)
  })
  assert.deepEqual(reSortedIds, ['mon', 'daily', 'fri'])
})

test('re-sorted: two in the list that do not meet on its day keep their order', () => {
  // B (1) on Mondays and Tuesdays, C (2) on Wednesdays, A (3) every day; Tuesday's list: A, C, B.
  // A over B; C, meeting A on Wednesdays only, still over it
  const prioritizedSchedules = [
    buildWeekSchedule('B', 1, 'MO,TU'),
    buildWeekSchedule('C', 2, 'WE'),
    buildWeekSchedule('A', 3, 'MO,TU,WE,TH,FR,SA,SU')
  ]
  const reSortedIds = buildReSortedPriorities({
    prioritizedSchedules,
    orderedIds: ['A', 'C', 'B'],
    ...getPriorityDay(1)
  })
  assert.deepEqual(reSortedIds, ['C', 'A', 'B'])
})

test('re-sorted: a list contradicting the priorities on other days (a loop), none', () => {
  // X meets Y on Mondays, Z on Tuesdays; Y over Z (they meet on Thursdays), Z over X: X put over Y
  const prioritizedSchedules = [
    buildWeekSchedule('Y', 1, 'MO,TH'),
    buildWeekSchedule('Z', 2, 'TU,TH'),
    buildWeekSchedule('X', 3, 'MO,TU')
  ]
  const reSortedIds = buildReSortedPriorities({
    prioritizedSchedules,
    orderedIds: ['X', 'Y'],
    ...getPriorityDay(0)
  })
  assert.equal(reSortedIds, null)
})

test('re-sorted: on a priority list day more than 400 days ahead, as on any other', () => {
  // A (1) and B (2) on three days from 1 June 2028; B put over A on the second
  const hours = { start: '2028-06-01T09:00:00', durationMinutes: 480, timeZone: 'UTC' }
  const recurrence = ['RRULE:FREQ=DAILY;COUNT=3']
  const prioritizedSchedules = [
    { id: 'A', position: 1, recurrence, ...hours },
    { id: 'B', position: 2, recurrence, ...hours }
  ]
  const priorityDayStartTs = Date.parse('2028-06-02T00:00:00Z')
  const reSortedIds = buildReSortedPriorities({
    prioritizedSchedules,
    orderedIds: ['B', 'A'],
    priorityDayStartTs,
    priorityDayEndTs: priorityDayStartTs + DAY_MS,
    nowTs: MONDAY_TS
  })
  assert.deepEqual(reSortedIds, ['B', 'A'])
})

test('re-sorted: two that meet only after the meeting range keep who is above', () => {
  // B every day 10–12 (1), A once on 1 June 2028 10–11 (2), C on Mondays 11–13 (3); C put over B
  // on a Monday: A, met by B only on its day, stays under B
  const timeZone = 'UTC'
  const prioritizedSchedules = [
    { id: 'B', position: 1, start: '2026-12-21T10:00:00', durationMinutes: 120, recurrence: DAILY },
    { id: 'A', position: 2, start: '2028-06-01T10:00:00', durationMinutes: 60, recurrence: [] },
    {
      id: 'C',
      position: 3,
      start: '2026-12-21T11:00:00',
      durationMinutes: 120,
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO']
    }
  ].map((schedule) => ({ ...schedule, timeZone }))
  const reSortedIds = buildReSortedPriorities({
    prioritizedSchedules,
    orderedIds: ['C', 'B'],
    ...getPriorityDay(0)
  })
  assert.deepEqual(reSortedIds, ['C', 'B', 'A'])
})

test('applied suggestions under all the user\'s own, some-days ones over every-day ones', () => {
  const prioritizedSchedules = [
    { id: 'daily-8', position: 1, source: 'suggestion', recurrence: DAILY },
    { id: 'own', position: 2, source: 'user', recurrence: DAILY },
    { id: 'daily-6', position: 3, source: 'suggestion', recurrence: DAILY },
    { id: 'friday', position: 4, source: 'suggestion', recurrence: FRIDAYS },
    { id: 'own-friday', position: 5, source: 'user', recurrence: FRIDAYS },
    { id: 'monday', position: 6, source: 'suggestion', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'] }
  ]

  assert.deepEqual(buildSuggestionsUnderUserPriorities(prioritizedSchedules.toReversed()), [
    'own',
    'own-friday',
    'friday',
    'monday',
    'daily-8',
    'daily-6'
  ])
  // (already so: nothing to move)
  const suggestionsUnderUserSchedules = [
    { id: 'own', position: 1, source: 'user', recurrence: DAILY },
    { id: 'friday', position: 2, source: 'suggestion', recurrence: FRIDAYS },
    { id: 'daily-8', position: 3, source: 'suggestion', recurrence: DAILY }
  ]
  const unmovedIds = buildSuggestionsUnderUserPriorities(suggestionsUnderUserSchedules.toReversed())
  assert.equal(unmovedIds, null)
})
