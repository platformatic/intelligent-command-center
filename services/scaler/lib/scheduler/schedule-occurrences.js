'use strict'

const { DateTime } = require('luxon')
const { RRule } = require('rrule')
const { getSlotId } = require('../ids')

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const MAX_RRULE_OCCURRENCES = 10000
const MAX_OCCURRENCE_LOOKBACK_DAYS = 366

function parseRrule (rrule) {
  let options
  try {
    options = RRule.parseString(rrule)
  } catch {
    throw new Error(`Invalid RRULE: ${rrule}`)
  }

  if (options?.freq == null) {
    throw new Error(`Invalid RRULE: ${rrule}`)
  }

  return options
}

function convertTsToRruleDate (timestamp, timezone) {
  const date = DateTime.fromMillis(timestamp, { zone: timezone })
  return new Date(Date.UTC(
    date.year,
    date.month - 1,
    date.day,
    date.hour,
    date.minute,
    date.second
  ))
}

function convertRruleDateToTs (rruleDate, timezone) {
  return DateTime.fromObject({
    year: rruleDate.getUTCFullYear(),
    month: rruleDate.getUTCMonth() + 1,
    day: rruleDate.getUTCDate(),
    hour: rruleDate.getUTCHours(),
    minute: rruleDate.getUTCMinutes(),
    second: rruleDate.getUTCSeconds()
  }, { zone: timezone }).toMillis()
}

function createRrule (rrule, startsAtTs, timezone) {
  return new RRule({
    ...parseRrule(rrule),
    dtstart: convertTsToRruleDate(startsAtTs, timezone)
  })
}

function getRruleOccurrenceStarts (
  rrule,
  startsAtTs,
  timezone,
  rangeStartTs,
  rangeEndTs
) {
  const rule = createRrule(rrule, startsAtTs, timezone)
  const rangeStart = convertTsToRruleDate(rangeStartTs, timezone)
  const rangeEnd = convertTsToRruleDate(rangeEndTs, timezone)

  const rruleDates = rule.between(
    rangeStart,
    rangeEnd,
    true,
    (rruleDate, index) => index <= MAX_RRULE_OCCURRENCES
  )
  if (rruleDates.length > MAX_RRULE_OCCURRENCES) {
    throw new Error(
      `RRULE produces more than ${MAX_RRULE_OCCURRENCES} occurrences in one range`
    )
  }

  return rruleDates
    .map((rruleDate) => convertRruleDateToTs(rruleDate, timezone))
    .filter((occurrenceStartTs) => {
      return occurrenceStartTs >= rangeStartTs && occurrenceStartTs < rangeEndTs
    })
}

function getScheduleOccurrenceStarts (schedule, rangeStartTs, rangeEndTs) {
  const startsAtTs = new Date(schedule.startsAt).getTime()
  const timezone = schedule.timezone
  const rrules = schedule.rrules ?? []

  if (rrules.length === 0) {
    return startsAtTs >= rangeStartTs && startsAtTs < rangeEndTs
      ? [startsAtTs]
      : []
  }

  const occurrenceStartsByRrule = rrules.map((rrule) => {
    return getRruleOccurrenceStarts(
      rrule,
      startsAtTs,
      timezone,
      rangeStartTs,
      rangeEndTs
    )
  })
  const [firstOccurrenceStarts, ...remainingOccurrenceStarts] = occurrenceStartsByRrule
  const remainingOccurrenceStartSets = remainingOccurrenceStarts.map((occurrenceStarts) => {
    return new Set(occurrenceStarts)
  })

  return firstOccurrenceStarts.filter((occurrenceStartTs) => {
    return remainingOccurrenceStartSets.every((occurrenceStartSet) => {
      return occurrenceStartSet.has(occurrenceStartTs)
    })
  })
}

function getFiniteRruleLastOccurrenceTs (rrule, startsAtTs, timezone) {
  const options = parseRrule(rrule)
  if (options.count == null && options.until == null) return null

  const occurrences = createRrule(rrule, startsAtTs, timezone).all(
    (rruleDate, index) => index <= MAX_RRULE_OCCURRENCES
  )
  if (occurrences.length > MAX_RRULE_OCCURRENCES) {
    throw new Error(
      `RRULE produces more than ${MAX_RRULE_OCCURRENCES} finite occurrences`
    )
  }
  const lastOccurrence = occurrences[occurrences.length - 1]
  return lastOccurrence == null
    ? null
    : convertRruleDateToTs(lastOccurrence, timezone)
}

function getScheduleExpiresAt ({
  startsAt,
  durationMinutes,
  timezone,
  rrules = []
}) {
  const startsAtTs = new Date(startsAt).getTime()
  const durationMs = durationMinutes * MINUTE_MS

  if (rrules.length === 0) {
    return new Date(startsAtTs + durationMs)
  }

  const finiteRruleEndTs = rrules
    .map((rrule) => getFiniteRruleLastOccurrenceTs(rrule, startsAtTs, timezone))
    .filter((lastOccurrenceTs) => lastOccurrenceTs != null)

  if (finiteRruleEndTs.length === 0) return null

  const lastPossibleOccurrenceTs = Math.min(...finiteRruleEndTs)
  const occurrenceStarts = getScheduleOccurrenceStarts(
    { startsAt, timezone, rrules },
    startsAtTs,
    lastPossibleOccurrenceTs + 1
  )
  const lastOccurrenceTs = occurrenceStarts[occurrenceStarts.length - 1]

  return lastOccurrenceTs == null
    ? new Date(startsAtTs)
    : new Date(lastOccurrenceTs + durationMs)
}

function * iterateOccurrenceSlotCandidates (
  schedule,
  occurrenceStarts,
  horizonStartTs,
  horizonEndTs,
  timeWindowMinutes
) {
  const timeWindowDurationMs = timeWindowMinutes * MINUTE_MS
  const scheduleDurationMs = schedule.durationMinutes * MINUTE_MS
  const expiresAtTs = schedule.expiresAt == null
    ? null
    : new Date(schedule.expiresAt).getTime()
  for (const occurrenceStartTs of occurrenceStarts) {
    for (
      let slotStartTs = occurrenceStartTs;
      slotStartTs < occurrenceStartTs + scheduleDurationMs;
      slotStartTs += timeWindowDurationMs
    ) {
      const isOutsideHorizon = slotStartTs < horizonStartTs || slotStartTs >= horizonEndTs
      const isOutsideActiveRange = expiresAtTs != null && slotStartTs >= expiresAtTs
      if (isOutsideHorizon || isOutsideActiveRange) continue

      yield {
        scheduleId: schedule.id,
        applicationId: schedule.applicationId,
        occurrenceStart: occurrenceStartTs,
        slotStart: slotStartTs,
        slotEnd: slotStartTs + timeWindowDurationMs,
        minPods: schedule.minPods,
        priority: schedule.priority,
        keys: schedule.keys
      }
    }
  }
}

function * iterateScheduleSlotCandidates (
  schedule,
  horizonStartTs,
  horizonEndTs,
  timeWindowMinutes
) {
  const scheduleDurationMs = schedule.durationMinutes * MINUTE_MS
  const occurrenceRangeStartTs = horizonStartTs - scheduleDurationMs
  const occurrenceStarts = getScheduleOccurrenceStarts(
    schedule,
    occurrenceRangeStartTs,
    horizonEndTs
  )

  yield * iterateOccurrenceSlotCandidates(
    schedule,
    occurrenceStarts,
    horizonStartTs,
    horizonEndTs,
    timeWindowMinutes
  )
}

function getRecentScheduleOccurrenceStarts (schedule, beforeTs, limit) {
  if (limit <= 0) return []

  let lookbackDays = 1
  while (true) {
    const rangeStartTs = beforeTs - lookbackDays * DAY_MS
    const occurrenceStarts = getScheduleOccurrenceStarts(
      schedule,
      rangeStartTs,
      beforeTs
    )
    if (
      occurrenceStarts.length >= limit ||
      lookbackDays === MAX_OCCURRENCE_LOOKBACK_DAYS
    ) {
      return occurrenceStarts.slice(-limit)
    }
    lookbackDays = Math.min(
      lookbackDays * 2,
      MAX_OCCURRENCE_LOOKBACK_DAYS
    )
  }
}

// The time-window row ids covered by a user schedule. This mirrors suggestion details:
// recent past slots use stats ids, today's slots emit both namespaces, and future slots use
// prediction ids. Recurrence and multi-window expansion stay shared with the scheduler.
function getScheduleOccurrenceIds (schedule, {
  applicationId,
  timeWindowMinutes,
  now,
  pastLimit,
  horizonDays,
  calendarTimezone = 'UTC'
}) {
  const today = DateTime.fromMillis(now, { zone: calendarTimezone }).startOf('day')
  const todayStartTs = today.toMillis()
  const tomorrowStartTs = today.plus({ days: 1 }).toMillis()
  const horizonEndTs = today.plus({ days: horizonDays + 1 }).toMillis()
  const lookbackStartTs = today.minus({ days: MAX_OCCURRENCE_LOOKBACK_DAYS }).toMillis()
  const durationMs = schedule.durationMinutes * MINUTE_MS

  const pastOccurrenceStarts = getRecentScheduleOccurrenceStarts(
    schedule,
    todayStartTs,
    pastLimit
  )
  const currentAndFutureOccurrenceStarts = getScheduleOccurrenceStarts(
    schedule,
    todayStartTs - durationMs,
    horizonEndTs
  )
  const occurrenceStarts = [...new Set([
    ...pastOccurrenceStarts,
    ...currentAndFutureOccurrenceStarts
  ])].sort((first, second) => first - second)

  const occurrenceIds = []
  const seenIds = new Set()
  const addId = (type, slotStart) => {
    const id = getSlotId(type, applicationId, slotStart)
    if (seenIds.has(id)) return
    seenIds.add(id)
    occurrenceIds.push(id)
  }

  for (const candidate of iterateOccurrenceSlotCandidates(
    schedule,
    occurrenceStarts,
    lookbackStartTs,
    horizonEndTs,
    timeWindowMinutes
  )) {
    if (candidate.slotStart < todayStartTs) {
      addId('stats', candidate.slotStart)
    } else if (candidate.slotStart >= tomorrowStartTs) {
      addId('pred', candidate.slotStart)
    } else {
      addId('stats', candidate.slotStart)
      addId('pred', candidate.slotStart)
    }
  }

  return occurrenceIds
}

function buildScheduleSlotCandidates (
  schedule,
  horizonStartTs,
  horizonEndTs,
  timeWindowMinutes
) {
  return Array.from(iterateScheduleSlotCandidates(
    schedule,
    horizonStartTs,
    horizonEndTs,
    timeWindowMinutes
  ))
}

module.exports = {
  MAX_RRULE_OCCURRENCES,
  parseRrule,
  getScheduleOccurrenceStarts,
  getScheduleExpiresAt,
  getScheduleOccurrenceIds,
  iterateOccurrenceSlotCandidates,
  iterateScheduleSlotCandidates,
  buildScheduleSlotCandidates
}
