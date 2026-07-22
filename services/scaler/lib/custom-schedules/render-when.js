'use strict'

const { RRule } = require('rrule')
const { DateTime } = require('luxon')

// "5 PM" / "9:30 AM" style clock, matching lib/pattern-predictor/suggestions.js's formatClock.
function clock (dt) {
  const period = dt.hour < 12 ? 'AM' : 'PM'
  const h12 = dt.hour % 12 === 0 ? 12 : dt.hour % 12
  return dt.minute === 0 ? `${h12} ${period}` : `${h12}:${String(dt.minute).padStart(2, '0')} ${period}`
}

// Server-rendered card text for a custom schedule: rrule.toText() (capitalized) or the one-shot
// date, plus the wall-clock window in the schedule's own timezone. The client shows it verbatim.
function renderWhen (schedule) {
  const zone = schedule.timezone || 'UTC'
  const start = DateTime.fromMillis(+new Date(schedule.dtstart), { zone })
  const end = DateTime.fromMillis(+new Date(schedule.dtend), { zone })
  const window = `from ${clock(start)} to ${clock(end)}`
  if (!schedule.rrule) return `On ${start.toISODate()}, ${window}`
  const text = RRule.fromString(schedule.rrule).toText()
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}, ${window}`
}

module.exports = { renderWhen }
