import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  formatClock,
  formatDateTime,
  formatHourBoundary,
  formatHourSpan,
  formatTime,
  getD3TimePattern,
  getDayjsTimePattern,
  is24Hour,
  setTimeFormat
} from './timeFormat.js'

test('24-hour clock by default, and for anything but 12h', (t) => {
  t.after(() => setTimeFormat('24h'))
  assert.equal(is24Hour(), true)
  setTimeFormat('12h')
  assert.equal(is24Hour(), false)
  setTimeFormat('13h')
  assert.equal(is24Hour(), true)
  setTimeFormat(undefined)
  assert.equal(is24Hour(), true)
})

test('times of day from minutes, on either clock', (t) => {
  t.after(() => setTimeFormat('24h'))
  setTimeFormat('12h')
  assert.equal(formatClock(13 * 60), '1 PM')
  assert.equal(formatClock(13 * 60 + 30), '1:30 PM')
  assert.equal(formatClock(0), '12 AM')
  assert.equal(formatClock(1440), '12 AM')
  assert.equal(formatHourBoundary(13), '1 PM')
  assert.equal(formatHourBoundary(24), '12 AM')
  assert.equal(formatHourSpan(9), '9 AM – 10 AM')
  setTimeFormat('24h')
  assert.equal(formatClock(13 * 60), '13:00')
  assert.equal(formatClock(9 * 60 + 5), '09:05')
  assert.equal(formatClock(1440), '00:00')
  assert.equal(formatHourBoundary(1), '01:00')
  assert.equal(formatHourBoundary(24), '24:00')
  assert.equal(formatHourSpan(9), '09:00 – 10:00')
  assert.equal(formatHourSpan(23), '23:00 – 24:00')
})

test('a Date\'s time, on either clock', (t) => {
  t.after(() => setTimeFormat('24h'))
  setTimeFormat('12h')
  const date = new Date(2026, 10, 16, 13, 5, 9)
  assert.equal(formatTime(date), '1:05 PM')
  assert.equal(formatTime(date, { seconds: true }), '1:05:09 PM')
  assert.match(formatDateTime(date), /Nov 16, 2026, 1:05 PM/)
  setTimeFormat('24h')
  assert.equal(formatTime(date), '13:05')
  assert.match(formatDateTime(date, { seconds: true }), /Nov 16, 2026, 13:05:09/)
})

test('dayjs and d3 patterns, on either clock', (t) => {
  t.after(() => setTimeFormat('24h'))
  setTimeFormat('12h')
  assert.equal(getDayjsTimePattern(), 'h:mm A')
  assert.equal(getDayjsTimePattern({ seconds: true }), 'h:mm:ss A')
  assert.equal(getD3TimePattern({ milliseconds: true }), '%I:%M:%S.%L %p')
  setTimeFormat('24h')
  assert.equal(getDayjsTimePattern({ milliseconds: true }), 'HH:mm:ss.SSS')
  assert.equal(getD3TimePattern({ seconds: true }), '%H:%M:%S')
})
