'use strict'

const { occurrenceStartsBetween, durationMs } = require('../scheduler/occurrences')

// Active custom schedules → per-slot floors over the horizon (spec §4). Each occurrence keeps
// its dtstart→dtend duration and is split into the slots it covers; overlapping schedules
// resolve by MAX per slot (ties keep the first seen — deterministic by input order).
function scheduleFloors ({ schedules, horizonStartMs, horizonEndMs, windowMs }) {
  const bySlot = new Map()
  for (const schedule of schedules) {
    const dur = durationMs(schedule)
    // An occurrence starting up to `dur` before the horizon can still cover its first slots.
    for (const occStart of occurrenceStartsBetween(schedule, horizonStartMs - dur, horizonEndMs)) {
      for (let slotStart = occStart; slotStart < occStart + dur; slotStart += windowMs) {
        if (slotStart < horizonStartMs || slotStart >= horizonEndMs) continue
        const existing = bySlot.get(slotStart)
        if (!existing || schedule.minPods > existing.value) {
          bySlot.set(slotStart, {
            slotStart,
            slotEnd: slotStart + windowMs,
            value: schedule.minPods,
            scheduleId: schedule.id
          })
        }
      }
    }
  }
  return [...bySlot.values()].sort((a, b) => a.slotStart - b.slotStart)
}

module.exports = { scheduleFloors }
