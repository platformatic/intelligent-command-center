'use strict'

// A schedule as the API gives it (`start`/`end` local, a shared `timeZone`, `recurrence` lines) built into the
// schedules row the plan enforcer reads (`durationMinutes`, `endsAt`), validated for meaning: a real timezone,
// recurrence lines we accept, an end after the start, occurrences on the cluster's time windows.

const { DateTime, IANAZone } = require('luxon')
const { RRule, rrulestr } = require('rrule')
const {
  LOCAL_DATE_TIME_FORMAT,
  parseLocalDateTime,
  shiftLocalDateTime,
  getLocalMinutesBetween,
  getLocalDateTimeInstantTs,
  getOccurrences
} = require('../../lib/planner/schedule-resolver')
const errors = require('../../lib/errors')

const MINUTE_MS = 60 * 1000
const DAY_MINUTES = 24 * 60
const MAX_COUNT = 1000
const MAX_INTERVAL = 1000
const MAX_RECURRENCE_YEARS = 10
const ACCEPTED_FREQUENCIES = new Set([RRule.DAILY, RRule.WEEKLY, RRule.MONTHLY, RRule.YEARLY])
const ACCEPTED_RULE_OPTIONS = new Set(['freq', 'interval', 'count', 'until', 'byweekday', 'bymonthday', 'bymonth', 'wkst'])
const MAX_MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const LOCAL_DATE_TIME_VALUE_PATTERN = /^\d{8}T\d{6}$/

function formatLocalDateTime (localDateTime) {
  const localDateTimeValue = parseLocalDateTime(localDateTime)
  if (!localDateTimeValue.isValid) {
    throw new errors.SCHEDULE_INVALID_TIME(localDateTime)
  }
  return localDateTimeValue.toFormat(LOCAL_DATE_TIME_FORMAT)
}

function validateTimeZone (timeZone) {
  if (!IANAZone.isValidZone(timeZone)) {
    throw new errors.SCHEDULE_INVALID_TIMEZONE(timeZone)
  }
}

// rrule.js walks a rule no month allows (30 February) day by day to the year 9999.
function isPossibleMonthDay ({ bymonthday, bymonth }) {
  const monthDays = [bymonthday ?? []].flat()
  const months = bymonth == null ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [bymonth].flat()
  return monthDays.length === 0 ||
    monthDays.some((monthDay) => months.some((month) => Math.abs(monthDay) <= MAX_MONTH_DAYS[month - 1]))
}

function isIntegerBetween (value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

// rrule.js keeps whatever number or weekday a rule has: it loops forever on an INTERVAL below 1, and for seconds on a
// COUNT below 1 or a month or a month day there is none of; a weekday it does not know is undefined.
function hasAcceptedValues ({ interval = 1, count = 1, bymonth = [], bymonthday = [], byweekday = [] }) {
  return isIntegerBetween(interval, 1, MAX_INTERVAL) &&
    isIntegerBetween(count, 1, MAX_COUNT) &&
    [bymonth].flat().every((month) => isIntegerBetween(month, 1, 12)) &&
    [bymonthday].flat().every((monthDay) => isIntegerBetween(Math.abs(monthDay), 1, 31)) &&
    [byweekday].flat().every((weekday) => weekday !== undefined)
}

// rrule.js reads UNTIL and EXDATE values as local times in the schedule's timezone, so a value in UTC (Z) or in another
// timezone (TZID) would be misread. A date-only UNTIL (as Google writes it) includes its day. COUNT and UNTIL are
// bounded so the occurrences can be listed.
function buildRuleLine (ruleLine, start) {
  const rule = ruleLine.slice('RRULE:'.length).replace(/UNTIL=(\d{8})(?=;|$)/, 'UNTIL=$1T235959')
  let ruleOptions
  try {
    ruleOptions = RRule.parseString(rule)
  } catch {
    throw new errors.SCHEDULE_INVALID_RECURRENCE(ruleLine)
  }
  const untilValue = rule.match(/UNTIL=([^;]*)/)?.[1]
  const isLocalUntil = untilValue == null || LOCAL_DATE_TIME_VALUE_PATTERN.test(untilValue)
  const lastUntilTs = parseLocalDateTime(start).plus({ years: MAX_RECURRENCE_YEARS }).toMillis()
  const isBounded = (ruleOptions.until ?? 0) <= lastUntilTs
  const hasAcceptedOptions = Object.keys(ruleOptions).every((ruleOption) => ACCEPTED_RULE_OPTIONS.has(ruleOption))
  const hasTwoEnds = ruleOptions.until != null && ruleOptions.count != null
  const isAccepted = ACCEPTED_FREQUENCIES.has(ruleOptions.freq) && hasAcceptedOptions && isLocalUntil && isBounded &&
    !hasTwoEnds && hasAcceptedValues(ruleOptions) && isPossibleMonthDay(ruleOptions)
  if (!isAccepted) {
    throw new errors.SCHEDULE_INVALID_RECURRENCE(ruleLine)
  }
  return `RRULE:${rule}`
}

function validateExdateLine (exdateLine) {
  const exdateValues = exdateLine.slice('EXDATE:'.length).split(',')
  const isLocalExdate = exdateValues.every((exdateValue) => LOCAL_DATE_TIME_VALUE_PATTERN.test(exdateValue))
  if (!exdateLine.startsWith('EXDATE:') || !isLocalExdate) {
    throw new errors.SCHEDULE_INVALID_RECURRENCE(exdateLine)
  }
}

function buildRecurrenceSet (start, recurrence) {
  const dtstartValue = parseLocalDateTime(start).toFormat("yyyyMMdd'T'HHmmss")
  return rrulestr([`DTSTART:${dtstartValue}`, ...recurrence].join('\n'), { forceset: true })
}

// One RRULE line and any EXDATE lines, or none: once. A rule must give an occurrence within the bound of its years.
function buildRecurrence (recurrence, start) {
  const ruleLines = recurrence.filter((line) => line.startsWith('RRULE:'))
  const exdateLines = recurrence.filter((line) => line.startsWith('EXDATE'))
  const hasOnlyKnownLines = ruleLines.length + exdateLines.length === recurrence.length
  const isOneRule = ruleLines.length === 1 || (ruleLines.length === 0 && exdateLines.length === 0)
  if (!hasOnlyKnownLines || !isOneRule) {
    throw new errors.SCHEDULE_INVALID_RECURRENCE(recurrence.join(', '))
  }
  for (const exdateLine of exdateLines) {
    validateExdateLine(exdateLine)
  }
  const builtRecurrence = recurrence.map((line) => line.startsWith('RRULE:') ? buildRuleLine(line, start) : line)
  if (ruleLines.length === 1) {
    const firstLocalStart = parseLocalDateTime(start)
    const firstLocalStarts = buildRecurrenceSet(start, builtRecurrence).between(
      firstLocalStart.toJSDate(),
      firstLocalStart.plus({ years: MAX_RECURRENCE_YEARS }).toJSDate(),
      true,
      (localStart, i) => i < 1
    )
    if (firstLocalStarts.length === 0) {
      throw new errors.SCHEDULE_INVALID_RECURRENCE(`${recurrence.join(', ')} gives no occurrence`)
    }
  }
  return builtRecurrence
}

// In local time: every occurrence lasts as many local minutes (an hour more or less on a clock
// change day)
function getDurationMinutes (start, end) {
  if (!parseLocalDateTime(start).isValid || !parseLocalDateTime(end).isValid) {
    throw new errors.SCHEDULE_INVALID_TIME(`${start} – ${end}`)
  }
  return getLocalMinutesBetween(start, end)
}

function validateDuration (durationMinutes, timeWindowMinutes) {
  const isWholeTimeWindows = durationMinutes % timeWindowMinutes === 0
  if (durationMinutes <= 0) {
    throw new errors.SCHEDULE_INVALID_TIME('its end must be after its start')
  }
  if (durationMinutes > DAY_MINUTES || !isWholeTimeWindows) {
    throw new errors.SCHEDULE_INVALID_TIME(
      `it lasts ${durationMinutes} minutes; it must last whole ${timeWindowMinutes}-minute windows, up to a day`
    )
  }
}

// Every occurrence must start on a time window boundary of the cluster's day. A clock change in either timezone can
// move an aligned first occurrence off them (a half-hour offset), so a year of occurrences is checked: offsets repeat
// yearly (and a change in the tz data later is not foreseen).
function validateTimeWindowAlignment (scheduleRule, timeWindowMinutes, clusterTimeZone) {
  const firstStart = DateTime.fromISO(scheduleRule.start, { zone: scheduleRule.timeZone })
  const lastStartTs = firstStart.plus({ years: 1 }).toMillis()
  const clusterZone = IANAZone.create(clusterTimeZone)
  const occurrences = getOccurrences(scheduleRule, firstStart.toMillis(), lastStartTs)
  const misalignedOccurrence = occurrences.find(({ startTs }) => {
    const clusterLocalMinutes = startTs / MINUTE_MS + clusterZone.offset(startTs)
    return clusterLocalMinutes % timeWindowMinutes !== 0
  })
  if (!misalignedOccurrence) return

  const misalignedStart = DateTime.fromMillis(
    misalignedOccurrence.startTs,
    { zone: scheduleRule.timeZone }
  )
  const misalignedLocalStart = misalignedStart.toFormat(LOCAL_DATE_TIME_FORMAT)
  const misalignedClusterTime = misalignedStart.setZone(clusterTimeZone).toFormat('HH:mm')
  throw new errors.SCHEDULE_INVALID_TIME(
    `every occurrence must start on a ${timeWindowMinutes}-minute boundary in ${clusterTimeZone}: ` +
    `${misalignedLocalStart} ${scheduleRule.timeZone} is ${misalignedClusterTime} there`
  )
}

// The end of its last occurrence; null when its recurrence never ends.
function getScheduleEndsAt ({ start, durationMinutes, timeZone, recurrence }) {
  const ruleLine = recurrence.find((line) => line.startsWith('RRULE:'))
  let lastLocalStart = start
  if (ruleLine) {
    const ruleOptions = RRule.parseString(ruleLine.slice('RRULE:'.length))
    if (ruleOptions.until == null && ruleOptions.count == null) {
      return null
    }
    const lastLocalStartDate = buildRecurrenceSet(start, recurrence).all().at(-1)
    lastLocalStart = DateTime.fromJSDate(lastLocalStartDate, { zone: 'UTC' })
      .toFormat(LOCAL_DATE_TIME_FORMAT)
  }
  const lastLocalEnd = shiftLocalDateTime(lastLocalStart, durationMinutes)
  return new Date(getLocalDateTimeInstantTs(lastLocalEnd, timeZone))
}

function buildScheduleRow (schedule, { clusterTimeZone, timeWindowMinutes }) {
  const timeZone = schedule.timeZone ?? clusterTimeZone
  validateTimeZone(timeZone)
  const start = formatLocalDateTime(schedule.start)
  const recurrence = buildRecurrence(schedule.recurrence ?? [], start)

  const durationMinutes = getDurationMinutes(start, schedule.end)
  validateDuration(durationMinutes, timeWindowMinutes)
  const scheduleRule = { start, durationMinutes, timeZone, recurrence }
  validateTimeWindowAlignment(scheduleRule, timeWindowMinutes, clusterTimeZone)

  const endsAt = getScheduleEndsAt(scheduleRule)

  // (a name only spaces: none, generated by the caller)
  const name = schedule.name?.trim() || null
  return { name, start, durationMinutes, timeZone, recurrence, pods: schedule.pods, endsAt }
}

// A schedules row back in the API's shape (`end` instead of the duration).
function formatSchedule (scheduleRow) {
  const {
    id,
    name,
    timeZone,
    start,
    durationMinutes,
    recurrence,
    pods,
    position,
    source
  } = scheduleRow
  const end = shiftLocalDateTime(start, durationMinutes)
  return { id, name, timeZone, start, end, recurrence, pods, position, source }
}

module.exports = { buildScheduleRow, formatSchedule }
