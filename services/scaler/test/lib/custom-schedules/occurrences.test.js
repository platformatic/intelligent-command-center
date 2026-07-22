'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scheduleOccurrences } = require('../../../lib/custom-schedules/occurrences')
const { slotId } = require('../../../lib/ids')

const HOUR = 60 * 60 * 1000

test('past → stats ids, future → pred ids, every covered slot, bounded', () => {
  const appId = '4dff09fc-1f45-4bcb-a935-16ec64d3fc71'
  const now = Date.UTC(2026, 7, 10, 12) // Monday noon
  const sched = {
    dtstart: new Date(Date.UTC(2026, 7, 3, 14)),
    dtend: new Date(Date.UTC(2026, 7, 3, 16)),
    rrule: 'FREQ=WEEKLY;BYDAY=MO',
    timezone: 'UTC'
  }
  const ids = scheduleOccurrences(sched, {
    applicationId: appId, windowMs: HOUR, now, pastLimit: 14, horizonDays: 7
  })
  assert.ok(ids.includes(slotId('stats', appId, Date.UTC(2026, 7, 3, 14)))) // past slot 1
  assert.ok(ids.includes(slotId('stats', appId, Date.UTC(2026, 7, 3, 15)))) // past slot 2
  assert.ok(ids.includes(slotId('pred', appId, Date.UTC(2026, 7, 17, 14)))) // next Monday
  // today (Aug 10) fires: BOTH ids for its slots (same convention as occurrencesFor)
  assert.ok(ids.includes(slotId('stats', appId, Date.UTC(2026, 7, 10, 14))))
  assert.ok(ids.includes(slotId('pred', appId, Date.UTC(2026, 7, 10, 14))))
})
