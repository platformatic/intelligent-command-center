'use strict'

const { DateTime, IANAZone } = require('luxon')
const { validateRrule } = require('../scheduler/occurrences')
const errors = require('../errors')

const DAY_MS = 24 * 60 * 60 * 1000

// An instant sits on a slot boundary in `zone`'s WALL clock: whole minutes-into-local-day
// divisible by the window, no sub-minute part.
function onSlotBoundary (ms, zone, windowMs) {
  const dt = DateTime.fromMillis(ms, { zone })
  const minutesIntoDay = dt.hour * 60 + dt.minute
  return dt.second === 0 && dt.millisecond === 0 &&
    (minutesIntoDay * 60 * 1000) % windowMs === 0
}

// Create-time validation (spec §3). Throws CUSTOM_SCHEDULE_* on the first violated rule.
function validateCustomScheduleInput (input, { windowMs }) {
  const { dtstart, dtend, rrule, timezone = 'UTC', minPods } = input

  if (!Number.isInteger(minPods) || minPods < 1) {
    throw new errors.CUSTOM_SCHEDULE_INVALID_LIMITS('minPods must be an integer >= 1')
  }

  if (!IANAZone.isValidZone(timezone)) {
    throw new errors.CUSTOM_SCHEDULE_INVALID_TIMEZONE(timezone)
  }

  const startMs = +new Date(dtstart)
  const endMs = +new Date(dtend)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new errors.CUSTOM_SCHEDULE_INVALID_TIME('dtend must be after dtstart')
  }

  // Both the January and July offsets (standard + DST) must divide the window, or wall-clock
  // slot boundaries drift off the absolute slot grid for part of the year.
  const year = DateTime.fromMillis(startMs, { zone: timezone }).year
  for (const month of [1, 7]) {
    const offsetMs = DateTime.fromObject({ year, month, day: 1 }, { zone: timezone }).offset * 60 * 1000
    if (offsetMs % windowMs !== 0) {
      throw new errors.CUSTOM_SCHEDULE_INVALID_TIMEZONE(
        `${timezone} (UTC offset is not a multiple of the time window)`)
    }
  }

  const duration = endMs - startMs
  if (duration < windowMs || duration > DAY_MS || duration % windowMs !== 0) {
    throw new errors.CUSTOM_SCHEDULE_INVALID_TIME(
      'duration must be a whole number of time windows, between one window and 24 hours')
  }
  if (!onSlotBoundary(startMs, timezone, windowMs) || !onSlotBoundary(endMs, timezone, windowMs)) {
    throw new errors.CUSTOM_SCHEDULE_INVALID_TIME('dtstart/dtend must land on time-window boundaries')
  }

  if (rrule) {
    try {
      validateRrule(rrule)
    } catch {
      throw new errors.CUSTOM_SCHEDULE_INVALID_RRULE(rrule)
    }
  }
}

module.exports = { validateCustomScheduleInput, onSlotBoundary }
