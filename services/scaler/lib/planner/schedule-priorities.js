'use strict'

// An application's schedule priorities (`position`, 1 the top: where schedules meet, the higher one
// wins): where a new schedule is put, the priorities re-sorted to the order of a priority list, and
// the applied suggestions moved under the user's own. The frontend's planner/schedulePriorities.js
// is a port of it, so the UI previews what the scaler does (kept the same by the frontend's
// priorities.test.js).

const { getOccurrences } = require('./schedule-resolver')

const DAY_MS = 24 * 60 * 60 * 1000
// How far past now, or past the priority list's day when later, two schedules are looked at for
// meeting: past a year, so every weekly and monthly repeat meets as it ever does
const MEETING_RANGE_MS = 400 * DAY_MS

// An every-day rule (no weekdays): an applied suggestion of some days only outranks an applied
// every-day one
function isDailySchedule ({ recurrence }) {
  return recurrence.some((line) => /^RRULE:FREQ=DAILY(;|$)/.test(line) && !line.includes('BYDAY'))
}

// Where a new schedule goes by its pods: directly below the lowest schedule with more pods; 1, the
// top, when none has
function getPodsPosition (prioritizedSchedules, pods) {
  let lowestOutrankingPosition = 0
  for (const prioritizedSchedule of prioritizedSchedules) {
    if (prioritizedSchedule.pods > pods) {
      lowestOutrankingPosition = Math.max(lowestOutrankingPosition, prioritizedSchedule.position)
    }
  }
  return lowestOutrankingPosition + 1
}

// The position a new `schedule` ({ pods, recurrence, ...hours }) takes in the priorities
// (`prioritizedSchedules`: the schedules in force before it is made, { id, pods, position, source,
// recurrence, ...hours }; those from that position down move one lower), by its `placement`:
// - 'top': 1, the top;
// - 'pods': by its pods (getPodsPosition);
// - 'suggestion' (a suggestion applied): by its pods, but under all the user's own schedules
//   (source not 'suggestion': theirs outrank what is suggested); an every-day one also under all
//   the applied ones of some days only, and one of some days only just over the highest applied
//   every-day one under all the user's own schedules it meets (the more specific wins, whichever is
//   applied first). The order of two that never meet changes nothing, and none is missed however
//   far ahead it meets (`hours`: start, timeZone, durationMinutes);
// - { under: id }: directly under that schedule, which must be in `prioritizedSchedules`.
function getPlacedPosition (prioritizedSchedules, schedule, placement) {
  if (placement === 'top') return 1
  if (placement.under !== undefined) {
    const upperSchedule = prioritizedSchedules.find(({ id }) => id === placement.under)
    return upperSchedule.position + 1
  }
  const podsPosition = getPodsPosition(prioritizedSchedules, schedule.pods)
  if (placement === 'pods') return podsPosition

  let lowestUserPosition = 0
  let highestDailyPosition = null
  let lowestSomeDaysPosition = null
  for (const prioritizedSchedule of prioritizedSchedules) {
    const { position } = prioritizedSchedule
    if (prioritizedSchedule.source !== 'suggestion') {
      lowestUserPosition = Math.max(lowestUserPosition, position)
    } else if (isDailySchedule(prioritizedSchedule)) {
      highestDailyPosition = Math.min(highestDailyPosition ?? position, position)
    } else {
      lowestSomeDaysPosition = Math.max(lowestSomeDaysPosition ?? position, position)
    }
  }
  const underUserPosition = Math.max(podsPosition, lowestUserPosition + 1)
  if (isDailySchedule(schedule)) {
    if (lowestSomeDaysPosition === null) return underUserPosition
    return Math.max(underUserPosition, lowestSomeDaysPosition + 1)
  }
  if (highestDailyPosition === null || highestDailyPosition >= underUserPosition) {
    return underUserPosition
  }

  // (the user's own under the highest every-day one: only those it meets keep it under them)
  let lowestMetUserPosition = 0
  for (const prioritizedSchedule of prioritizedSchedules) {
    const { position } = prioritizedSchedule
    if (
      prioritizedSchedule.source !== 'suggestion' &&
      position > Math.max(lowestMetUserPosition, highestDailyPosition) &&
      isMeetingAfterStart(schedule, prioritizedSchedule, -Infinity)
    ) {
      lowestMetUserPosition = position
    }
  }
  let placedPosition = underUserPosition
  for (const prioritizedSchedule of prioritizedSchedules) {
    const { position } = prioritizedSchedule
    if (
      prioritizedSchedule.source === 'suggestion' &&
      isDailySchedule(prioritizedSchedule) &&
      position > lowestMetUserPosition
    ) {
      placedPosition = Math.min(placedPosition, position)
    }
  }
  return placedPosition
}

// Whether two schedules' occurrences ([{ startTs, endTs }], each in time order) meet anywhere
function isOccurrenceMeeting (occurrences, otherOccurrences) {
  let otherIndex = 0
  for (const { startTs, endTs } of occurrences) {
    while (otherIndex < otherOccurrences.length && otherOccurrences[otherIndex].endTs <= startTs) {
      otherIndex++
    }
    if (otherIndex < otherOccurrences.length && otherOccurrences[otherIndex].startTs < endTs) {
      return true
    }
  }
  return false
}

// Whether two schedules meet in the meeting range's length after both have started, from
// `meetingFromTs` on. `checkedToTs`: up to when they are known not to meet (one starting past it)
function isMeetingAfterStart (schedule, otherSchedule, meetingFromTs, checkedToTs = -Infinity) {
  // (a local time read as UTC: a day early is before its instant in any timezone)
  const startedTs = Math.max(
    meetingFromTs,
    Date.parse(`${schedule.start}Z`) - DAY_MS,
    Date.parse(`${otherSchedule.start}Z`) - DAY_MS
  )
  const startedToTs = startedTs + MEETING_RANGE_MS
  if (startedToTs <= checkedToTs) return false

  const occurrences = getOccurrences(schedule, startedTs, startedToTs)
  const otherOccurrences = getOccurrences(otherSchedule, startedTs, startedToTs)
  return isOccurrenceMeeting(occurrences, otherOccurrences)
}

// The schedules top down, each time the highest (in `sortedSchedules`' order) of those no
// remaining one must be over (`belowIdsById`: the ones each must be over). → ids; null: a loop
function getTopDownIds (sortedSchedules, belowIdsById) {
  const aboveCountById = new Map(sortedSchedules.map(({ id }) => [id, 0]))
  for (const belowIds of belowIdsById.values()) {
    for (const belowId of belowIds) {
      aboveCountById.set(belowId, aboveCountById.get(belowId) + 1)
    }
  }
  const topDownIds = []
  const placedIds = new Set()
  while (topDownIds.length < sortedSchedules.length) {
    const freeSchedule = sortedSchedules.find(({ id }) => {
      return !placedIds.has(id) && aboveCountById.get(id) === 0
    })
    if (!freeSchedule) return null

    topDownIds.push(freeSchedule.id)
    placedIds.add(freeSchedule.id)
    for (const belowId of belowIdsById.get(freeSchedule.id)) {
      aboveCountById.set(belowId, aboveCountById.get(belowId) - 1)
    }
  }
  return topDownIds
}

// The priorities re-sorted to a priority list's order: every two schedules that meet keep who is
// above, except two in the list that meet on its day, which take the list's order; the priorities
// then rebuilt top down, each time the highest of those no remaining one must be over. So nothing
// the list did not show changes, the meaningless order of schedules that never meet giving way.
// Two that change places without meeting in the meeting range are looked at after both have
// started too, and keep who is above when they meet there.
// `prioritizedSchedules`: all in force, with their positions and rules; `orderedIds`: the list's
// ids, top first; `priorityDayStartTs`–`priorityDayEndTs`: the list's day. → ids, top first; null:
// the list contradicts the priorities on other days (a loop)
function buildReSortedPriorities ({
  prioritizedSchedules,
  orderedIds,
  priorityDayStartTs,
  priorityDayEndTs,
  nowTs
}) {
  const sortedSchedules = prioritizedSchedules.toSorted((a, b) => a.position - b.position)
  const meetingFromTs = Math.min(nowTs, priorityDayStartTs)
  const meetingToTs = Math.max(nowTs, priorityDayEndTs) + MEETING_RANGE_MS
  const occurrencesById = new Map()
  const priorityDayOccurrencesById = new Map()
  for (const schedule of sortedSchedules) {
    const occurrences = getOccurrences(schedule, meetingFromTs, meetingToTs)
    occurrencesById.set(schedule.id, occurrences)
    if (orderedIds.includes(schedule.id)) {
      const priorityDayOccurrences = getOccurrences(schedule, priorityDayStartTs, priorityDayEndTs)
      priorityDayOccurrencesById.set(schedule.id, priorityDayOccurrences)
    }
  }
  // (per schedule, the ones it must be over; the pairs, upper first, not meeting in the range)
  const belowIdsById = new Map(sortedSchedules.map(({ id }) => [id, []]))
  let unmetSchedulePairs = []
  for (let i = 0; i < sortedSchedules.length; i++) {
    for (let j = i + 1; j < sortedSchedules.length; j++) {
      const upperId = sortedSchedules[i].id
      const lowerId = sortedSchedules[j].id
      const upperOccurrences = occurrencesById.get(upperId)
      const lowerOccurrences = occurrencesById.get(lowerId)
      if (!isOccurrenceMeeting(upperOccurrences, lowerOccurrences)) {
        unmetSchedulePairs.push([sortedSchedules[i], sortedSchedules[j]])
        continue
      }

      const isMeetingOnPriorityDay = priorityDayOccurrencesById.has(upperId) &&
        priorityDayOccurrencesById.has(lowerId) &&
        isOccurrenceMeeting(
          priorityDayOccurrencesById.get(upperId),
          priorityDayOccurrencesById.get(lowerId)
        )
      const isSwapped = isMeetingOnPriorityDay &&
        orderedIds.indexOf(upperId) > orderedIds.indexOf(lowerId)
      const [aboveId, belowId] = isSwapped ? [lowerId, upperId] : [upperId, lowerId]
      belowIdsById.get(aboveId).push(belowId)
    }
  }
  let reSortedIds = getTopDownIds(sortedSchedules, belowIdsById)
  while (reSortedIds) {
    const reSortedIndexById = new Map(reSortedIds.map((id, index) => [id, index]))
    const keptSchedulePairs = []
    let isPairMeetingLater = false
    for (const [upperSchedule, lowerSchedule] of unmetSchedulePairs) {
      if (reSortedIndexById.get(upperSchedule.id) < reSortedIndexById.get(lowerSchedule.id)) {
        keptSchedulePairs.push([upperSchedule, lowerSchedule])
      } else if (isMeetingAfterStart(upperSchedule, lowerSchedule, meetingFromTs, meetingToTs)) {
        belowIdsById.get(upperSchedule.id).push(lowerSchedule.id)
        isPairMeetingLater = true
      }
    }
    if (!isPairMeetingLater) return reSortedIds

    unmetSchedulePairs = keptSchedulePairs
    reSortedIds = getTopDownIds(sortedSchedules, belowIdsById)
  }
  return null
}

// The priorities (`prioritizedSchedules`: the schedules in force, { id, position, source,
// recurrence }) with every applied suggestion under all the user's own, as they are kept while
// suggestions are auto-applied: the user's own, then the applied ones of some days only, then the
// every-day ones (the more specific wins), each in their order. → ids, top first; null: the
// priorities are already so
function buildSuggestionsUnderUserPriorities (prioritizedSchedules) {
  const sortedSchedules = prioritizedSchedules.toSorted((a, b) => a.position - b.position)
  const userScheduleIds = []
  const someDaysScheduleIds = []
  const dailyScheduleIds = []
  for (const schedule of sortedSchedules) {
    if (schedule.source !== 'suggestion') {
      userScheduleIds.push(schedule.id)
    } else if (isDailySchedule(schedule)) {
      dailyScheduleIds.push(schedule.id)
    } else {
      someDaysScheduleIds.push(schedule.id)
    }
  }
  const prioritizedIds = [...userScheduleIds, ...someDaysScheduleIds, ...dailyScheduleIds]
  for (const [index, { id }] of sortedSchedules.entries()) {
    if (prioritizedIds[index] !== id) return prioritizedIds
  }
  return null
}

module.exports = { getPlacedPosition, buildReSortedPriorities, buildSuggestionsUnderUserPriorities }
