'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  validateUserScheduleInput
} = require('../../plugins/planner/user-schedules')

const TIME_WINDOW_MINUTES = 60
const validInput = {
  name: 'Business hours',
  startsAt: '2026-08-03T14:00:00.000Z',
  durationMinutes: 120,
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  timezone: 'UTC',
  minPods: 5
}

function assertInvalidInput (input, errorCode) {
  assert.throws(
    () => validateUserScheduleInput(input, TIME_WINDOW_MINUTES),
    (error) => error.code.includes(errorCode)
  )
}

test('accepts recurring, one-shot and timezone-aware schedules', () => {
  validateUserScheduleInput(validInput, TIME_WINDOW_MINUTES)
  validateUserScheduleInput({
    ...validInput,
    rrule: null
  }, TIME_WINDOW_MINUTES)
  validateUserScheduleInput({
    ...validInput,
    timezone: 'Europe/Berlin',
    startsAt: '2026-08-03T12:00:00.000Z'
  }, TIME_WINDOW_MINUTES)
})

test('rejects invalid user schedule fields', () => {
  assertInvalidInput({ ...validInput, name: '' }, 'INVALID_NAME')
  assertInvalidInput({ ...validInput, durationMinutes: 0 }, 'INVALID_TIME')
  assertInvalidInput({
    ...validInput,
    startsAt: '2026-08-03T14:33:00.000Z'
  }, 'INVALID_TIME')
  assertInvalidInput({ ...validInput, durationMinutes: 2880 }, 'INVALID_TIME')
  assertInvalidInput({ ...validInput, timezone: undefined }, 'INVALID_TIMEZONE')
  assertInvalidInput({
    ...validInput,
    timezone: 'Asia/Kathmandu'
  }, 'INVALID_TIMEZONE')
  assertInvalidInput({
    ...validInput,
    timezone: 'Not/AZone'
  }, 'INVALID_TIMEZONE')
  assertInvalidInput({ ...validInput, rrule: 'BOGUS' }, 'INVALID_RRULE')
  assertInvalidInput({ ...validInput, rrule: 'BYDAY=MO' }, 'INVALID_RRULE')
  assertInvalidInput({
    ...validInput,
    rrule: 'FREQ=DAILY;BYMINUTE=30'
  }, 'INVALID_RRULE')
  assertInvalidInput({
    ...validInput,
    rrule: 'FREQ=DAILY;COUNT=10001'
  }, 'INVALID_RRULE')
})
