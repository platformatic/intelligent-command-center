'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { composeScheduleSlots } = require('../../../lib/scheduler/schedule-composer')

function buildCandidate (overrides) {
  return {
    applicationId: 'application-a',
    scheduleId: 'schedule-a',
    slotStart: 100,
    slotEnd: 200,
    minPods: 2,
    priority: 10,
    keys: [],
    ...overrides
  }
}

test('higher priority wins before specificity and minPods', () => {
  const slots = composeScheduleSlots([
    buildCandidate({ scheduleId: 'pattern', minPods: 20, keys: ['dow|1'] }),
    buildCandidate({ scheduleId: 'custom', minPods: 3, priority: 20 })
  ])

  assert.equal(slots[0].scheduleId, 'custom')
  assert.equal(slots[0].minPods, 3)
})

test('strict key superset wins before minPods', () => {
  const slots = composeScheduleSlots([
    buildCandidate({ scheduleId: 'monday', minPods: 20, keys: ['dow|1'] }),
    buildCandidate({
      scheduleId: 'monday-15',
      minPods: 3,
      keys: ['dom|15', 'dow|1']
    })
  ])

  assert.equal(slots[0].scheduleId, 'monday-15')
})

test('incomparable schedules resolve by minPods', () => {
  const slots = composeScheduleSlots([
    buildCandidate({ scheduleId: 'monday', minPods: 5, keys: ['dow|1'] }),
    buildCandidate({ scheduleId: 'day-15', minPods: 8, keys: ['dom|15'] })
  ])

  assert.equal(slots[0].scheduleId, 'day-15')
})

test('equal candidates resolve deterministically and clamp minPods', () => {
  const slots = composeScheduleSlots([
    buildCandidate({ scheduleId: 'schedule-b', minPods: 20 }),
    buildCandidate({ scheduleId: 'schedule-a', minPods: 20 })
  ], { minPods: 2, maxPods: 10 })

  assert.equal(slots[0].scheduleId, 'schedule-a')
  assert.equal(slots[0].unclampedMinPods, 20)
  assert.equal(slots[0].minPods, 10)
})
