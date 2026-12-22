'use strict'

// Resolves which schedule wins each time window of a range. A schedule repeats by its recurrence (one RRULE line and
// any EXDATE lines) from its first occurrence (`start`, local in `timeZone`), every occurrence starting at the same
// local time and lasting `durationMinutes` in local time (an hour more or less on a clock
// change day). Where schedules meet, the one higher in priority (`position`, 1 the top) wins,
// then more pods, then the lower id (so the winner never depends on the order schedules are read in).
//
// rrule.js expands in plain UTC used as local time (a TZID is ~100× slower): a "local date-time ms"
// is the local time in the schedule's timezone read as if it were UTC. rrule.js reads every
// DTSTART, UNTIL and EXDATE value that way, with or without a trailing Z, so UNTIL and EXDATE are
// local times in the schedule's timezone.

const { DateTime, IANAZone } = require('luxon')
const { RRule, rrulestr } = require('rrule')

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const WEEK_MS = 7 * DAY_MS
const MAX_CACHED_DAYS = 100_000
// A local time without a zone, as schedules and suggestion stretches carry it.
const LOCAL_DATE_TIME_FORMAT = "yyyy-MM-dd'T'HH:mm:ss"

// An offset lookup (Intl) costs more than the rest of the expansion, so it is looked up once per zone and UTC day;
// on a day with a clock change, per instant. Offsets are tz data: they never go stale.
const dayOffsetMsByDayByZone = new Map()

function getOffsetMs (ts, zone) {
  let dayOffsetMsByDay = dayOffsetMsByDayByZone.get(zone.name)
  if (!dayOffsetMsByDay || dayOffsetMsByDay.size >= MAX_CACHED_DAYS) {
    dayOffsetMsByDay = new Map()
    dayOffsetMsByDayByZone.set(zone.name, dayOffsetMsByDay)
  }
  const day = Math.floor(ts / DAY_MS)
  let dayOffsetMs = dayOffsetMsByDay.get(day)
  if (dayOffsetMs === undefined) {
    const dayStartOffsetMs = zone.offset(day * DAY_MS) * MINUTE_MS
    const nextDayStartOffsetMs = zone.offset((day + 1) * DAY_MS) * MINUTE_MS
    dayOffsetMs = dayStartOffsetMs === nextDayStartOffsetMs ? dayStartOffsetMs : null
    dayOffsetMsByDay.set(day, dayOffsetMs)
  }
  return dayOffsetMs ?? zone.offset(ts) * MINUTE_MS
}

function getLocalDateTimeMs (ts, zone) {
  return ts + getOffsetMs(ts, zone)
}

// RFC 5545: a local time skipped by a clock change takes the offset from before the change (02:30 → 03:30); a local
// time repeated by one is its first instant.
function getInstantTs (localDateTimeMs, zone) {
  const offsetBeforeMs = getOffsetMs(localDateTimeMs - DAY_MS, zone)
  const offsetAfterMs = getOffsetMs(localDateTimeMs + DAY_MS, zone)
  const instantTss = [localDateTimeMs - offsetBeforeMs, localDateTimeMs - offsetAfterMs]
    .filter((instantTs) => getLocalDateTimeMs(instantTs, zone) === localDateTimeMs)
  return instantTss.length > 0 ? Math.min(...instantTss) : localDateTimeMs - offsetBeforeMs
}

// A local time read in UTC
function parseLocalDateTime (localDateTime) {
  return DateTime.fromISO(localDateTime, { zone: 'UTC' })
}

// A local time moved `minutes` in local time
function shiftLocalDateTime (localDateTime, minutes) {
  return parseLocalDateTime(localDateTime).plus({ minutes }).toFormat(LOCAL_DATE_TIME_FORMAT)
}

// Local-time minutes from one local time to another
function getLocalMinutesBetween (fromLocalDateTime, toLocalDateTime) {
  const fromDateTime = parseLocalDateTime(fromLocalDateTime)
  return parseLocalDateTime(toLocalDateTime).diff(fromDateTime, 'minutes').minutes
}

// A local time ('YYYY-MM-DDTHH:mm:ss' in `timeZone`) as the instant (ms), as occurrences resolve it
function getLocalDateTimeInstantTs (localDateTime, timeZone) {
  const localDateTimeMs = parseLocalDateTime(localDateTime).toMillis()
  return getInstantTs(localDateTimeMs, IANAZone.create(timeZone))
}

function formatLocalDateTimeMs (localDateTimeMs) {
  return new Date(localDateTimeMs).toISOString().slice(0, 19).replace(/[-:]/g, '')
}

// A later DTSTART giving the same occurrences from the search start on, so rrule.js does not walk from a first start
// long ago. Moving it by whole periods of a daily or weekly rule keeps them; a week of margin keeps the moved start's
// partial week (BYDAY days before it) out of the search. A counted rule, or a monthly or yearly one, keeps its start.
function getAnchorLocalDateTimeMs (firstLocalDateTimeMs, ruleLine, searchStartLocalDateTimeMs) {
  const { freq, interval = 1, count } = RRule.parseString(ruleLine)
  const isMovable = (freq === RRule.DAILY || freq === RRule.WEEKLY) && count == null
  if (!isMovable) {
    return firstLocalDateTimeMs
  }
  const periodMs = interval * (freq === RRule.DAILY ? DAY_MS : WEEK_MS)
  const searchStartOffsetMs = searchStartLocalDateTimeMs - WEEK_MS - firstLocalDateTimeMs
  const skippedPeriods = Math.floor(searchStartOffsetMs / periodMs)
  return firstLocalDateTimeMs + Math.max(0, skippedPeriods) * periodMs
}

function getLocalStartTss (
  firstLocalDateTimeMs,
  recurrence,
  searchStartLocalDateTimeMs,
  searchEndLocalDateTimeMs
) {
  const ruleLine = recurrence.find((line) => line.startsWith('RRULE:'))
  if (!ruleLine) {
    return [firstLocalDateTimeMs]
  }
  const anchorLocalDateTimeMs = getAnchorLocalDateTimeMs(
    firstLocalDateTimeMs,
    ruleLine,
    searchStartLocalDateTimeMs
  )
  const recurrenceSet = rrulestr(
    [`DTSTART:${formatLocalDateTimeMs(anchorLocalDateTimeMs)}`, ...recurrence].join('\n'),
    { forceset: true }
  )
  const localStarts = recurrenceSet.between(
    new Date(searchStartLocalDateTimeMs),
    new Date(searchEndLocalDateTimeMs),
    true
  )
  return localStarts.map((localStart) => localStart.getTime())
}

// Occurrences overlapping the range. The local search range is a day wider on each side: a clock change shifts local
// times against instants, and an occurrence already running at the range start counts.
function getOccurrences ({ start, timeZone, recurrence, durationMinutes }, rangeStartTs, rangeEndTs) {
  const zone = IANAZone.create(timeZone)
  const durationMs = durationMinutes * MINUTE_MS
  const firstLocalDateTimeMs = parseLocalDateTime(start).toMillis()
  const searchStartLocalDateTimeMs = getLocalDateTimeMs(rangeStartTs - durationMs, zone) - DAY_MS
  const searchEndLocalDateTimeMs = getLocalDateTimeMs(rangeEndTs, zone) + DAY_MS
  const localStartTss = getLocalStartTss(
    firstLocalDateTimeMs,
    recurrence,
    searchStartLocalDateTimeMs,
    searchEndLocalDateTimeMs
  )
  const occurrences = []
  for (const localStartTs of localStartTss) {
    const startTs = getInstantTs(localStartTs, zone)
    const endTs = getInstantTs(localStartTs + durationMs, zone)
    if (endTs > rangeStartTs && startTs < rangeEndTs) {
      occurrences.push({ startTs, endTs })
    }
  }
  return occurrences
}

// (higher in priority in its application, 1 the top; then, as Google's scaling schedules, the
// highest minimum)
function isStrongerSchedule (schedule, otherSchedule) {
  const schedulePosition = schedule.position ?? Infinity
  const otherSchedulePosition = otherSchedule.position ?? Infinity
  if (schedulePosition !== otherSchedulePosition) {
    return schedulePosition < otherSchedulePosition
  }
  if (schedule.pods !== otherSchedule.pods) {
    return schedule.pods > otherSchedule.pods
  }
  return schedule.id < otherSchedule.id
}

// Winners by time window start (ms), in time order: { scheduleId, pods, source }. A window no
// schedule covers is absent. Windows are counted from `rangeStartTs`, which must be a time window
// boundary; an occurrence covering part of a window covers it.
function resolveTimeWindowWinners ({ schedules, rangeStartTs, rangeEndTs, timeWindowMinutes }) {
  const timeWindowMs = timeWindowMinutes * MINUTE_MS
  const winningSchedules = new Array(Math.ceil((rangeEndTs - rangeStartTs) / timeWindowMs))
  for (const schedule of schedules) {
    for (const { startTs, endTs } of getOccurrences(schedule, rangeStartTs, rangeEndTs)) {
      const firstTimeWindowIndex = Math.max(0, Math.floor((startTs - rangeStartTs) / timeWindowMs))
      const endTimeWindowIndex = Math.min(winningSchedules.length, Math.ceil((endTs - rangeStartTs) / timeWindowMs))
      for (let i = firstTimeWindowIndex; i < endTimeWindowIndex; i++) {
        const winningSchedule = winningSchedules[i]
        if (!winningSchedule || isStrongerSchedule(schedule, winningSchedule)) {
          winningSchedules[i] = schedule
        }
      }
    }
  }
  const timeWindowWinners = new Map()
  for (let i = 0; i < winningSchedules.length; i++) {
    const winningSchedule = winningSchedules[i]
    if (winningSchedule) {
      const timeWindowStartTs = rangeStartTs + i * timeWindowMs
      const { id: scheduleId, pods, source } = winningSchedule
      timeWindowWinners.set(timeWindowStartTs, { scheduleId, pods, source })
    }
  }
  return timeWindowWinners
}

module.exports = {
  LOCAL_DATE_TIME_FORMAT,
  parseLocalDateTime,
  shiftLocalDateTime,
  getLocalMinutesBetween,
  getLocalDateTimeInstantTs,
  getOccurrences,
  resolveTimeWindowWinners
}
