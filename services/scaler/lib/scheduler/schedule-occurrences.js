'use strict'

const { DateTime } = require('luxon')
const { RRule } = require('rrule')

const MINUTE_MS = 60 * 1000
const MAX_RRULE_OCCURRENCES = 10000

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

function * iterateScheduleSlotCandidates (
  schedule,
  horizonStartTs,
  horizonEndTs,
  timeWindowMinutes
) {
  const timeWindowDurationMs = timeWindowMinutes * MINUTE_MS
  const scheduleDurationMs = schedule.durationMinutes * MINUTE_MS
  const occurrenceRangeStartTs = horizonStartTs - scheduleDurationMs
  const occurrenceStarts = getScheduleOccurrenceStarts(
    schedule,
    occurrenceRangeStartTs,
    horizonEndTs
  )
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
        slotStart: slotStartTs,
        slotEnd: slotStartTs + timeWindowDurationMs,
        minPods: schedule.minPods,
        priority: schedule.priority,
        keys: schedule.keys
      }
    }
  }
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
  iterateScheduleSlotCandidates,
  buildScheduleSlotCandidates
}
