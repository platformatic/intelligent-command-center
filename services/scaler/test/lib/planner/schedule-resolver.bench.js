'use strict'

// Not run by `npm test`: `node test/lib/planner/schedule-resolver.bench.js`. Budget: 50 ms for two months.

const { resolveTimeWindowWinners } = require('../../../lib/planner/schedule-resolver')

const DAY_MS = 24 * 60 * 60 * 1000

function buildSchedules () {
  const schedules = []
  for (let i = 0; i < 48; i++) {
    const hour = String(Math.floor(i / 2)).padStart(2, '0')
    const minute = i % 2 ? '30' : '00'
    schedules.push({
      id: `d${i}`,
      pods: i % 7,
      start: `2025-12-04T${hour}:${minute}:00`,
      durationMinutes: 30,
      timeZone: 'Europe/Kyiv',
      recurrence: ['RRULE:FREQ=DAILY']
    })
  }
  for (let i = 0; i < 12; i++) {
    schedules.push({
      id: `w${i}`,
      pods: 9,
      start: '2025-12-05T10:00:00',
      durationMinutes: 60,
      timeZone: 'Europe/Kyiv',
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR']
    })
  }
  return schedules
}

function measureResolution (schedules, days) {
  const rangeStartTs = Date.parse('2026-12-01T00:00:00Z')
  const startedAt = performance.now()
  resolveTimeWindowWinners({
    schedules,
    rangeStartTs,
    rangeEndTs: rangeStartTs + days * DAY_MS,
    timeWindowMinutes: 30
  })
  return performance.now() - startedAt
}

const schedules = buildSchedules()
console.log(`60 schedules, 4 weeks (cold): ${measureResolution(schedules, 28).toFixed(1)} ms`)
console.log(`60 schedules, 4 weeks: ${measureResolution(schedules, 28).toFixed(1)} ms`)
console.log(`60 schedules, 2 months: ${measureResolution(schedules, 61).toFixed(1)} ms`)
console.log(`60 schedules, 24 hours: ${measureResolution(schedules, 1).toFixed(1)} ms`)
