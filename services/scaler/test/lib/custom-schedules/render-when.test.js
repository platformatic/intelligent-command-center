'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { renderWhen } = require('../../../lib/custom-schedules/render-when')

const sched = (over) => ({
  dtstart: new Date(Date.UTC(2026, 7, 3, 14)),
  dtend: new Date(Date.UTC(2026, 7, 3, 16)),
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  timezone: 'UTC',
  ...over
})

test('recurring: rrule text + window', () => {
  assert.equal(renderWhen(sched()), 'Every week on Monday, from 2 PM to 4 PM')
})

test('one-shot: date + window', () => {
  assert.equal(renderWhen(sched({ rrule: null })), 'On 2026-08-03, from 2 PM to 4 PM')
})

test('wall clock renders in the schedule timezone', () => {
  const s = sched({
    timezone: 'Europe/Berlin',
    dtstart: new Date(Date.UTC(2026, 7, 3, 12)),
    dtend: new Date(Date.UTC(2026, 7, 3, 14))
  })
  assert.equal(renderWhen(s), 'Every week on Monday, from 2 PM to 4 PM') // 14:00 Berlin wall
})
