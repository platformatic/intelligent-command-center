'use strict'

const { occurrenceStartsBetween, durationMs } = require('../scheduler/occurrences')
const { slotId } = require('../ids')

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_LOOKBACK_DAYS = 366 // same bound as lib/pattern-predictor/occurrences.js

// Slot ids a custom schedule covers, past + future — the same convention as occurrencesFor:
// stats ids strictly before today, pred ids strictly after, BOTH for today's slots. Generated,
// never queried (a stored list would freeze). Past output is capped at `pastLimit` slot ids
// (newest kept).
function scheduleOccurrences (schedule, { applicationId, windowMs, now, pastLimit, horizonDays }) {
  const todayMid = Math.floor(now / DAY_MS) * DAY_MS
  const dur = durationMs(schedule)
  const from = todayMid - MAX_LOOKBACK_DAYS * DAY_MS
  const to = todayMid + (horizonDays + 1) * DAY_MS

  const past = []
  const today = []
  const future = []
  for (const occStart of occurrenceStartsBetween(schedule, from, to)) {
    for (let slotStart = occStart; slotStart < occStart + dur; slotStart += windowMs) {
      if (slotStart < todayMid) {
        past.push(slotId('stats', applicationId, slotStart))
      } else if (slotStart >= todayMid + DAY_MS) {
        future.push(slotId('pred', applicationId, slotStart))
      } else {
        today.push(slotId('stats', applicationId, slotStart), slotId('pred', applicationId, slotStart))
      }
    }
  }
  return [...past.slice(-pastLimit), ...today, ...future]
}

module.exports = { scheduleOccurrences }
