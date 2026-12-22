import { describe, test } from 'node:test'
import assert from 'node:assert'
import { getFormattedDate, getFormattedTimeAndDate, getFormattedLogTimestamp } from '../src/utilities/dates.js'
import { setTimeFormat } from '../src/utilities/timeFormat.js'

describe('getFormattedDate', () => {
  test('should print \'-\' for invalid date types', () => {
    const invalidDates = [
      '-',
      'invalid date',
      {},
      [],
      null,
      undefined
    ]
    for (let i = 0; i < invalidDates.length; i++) {
      assert.equal(getFormattedDate(invalidDates[i]), '-')
    }
  })
  test('should print formatted date', (t) => {
    const input = '2024-02-20T09:52:57.858Z'
    const expected = 'Feb 20, 2024'

    assert.equal(getFormattedDate(input), expected)
  })
})

describe('getFormattedTimeAndDate', () => {
  test('should print \'-\' for invalid date types', () => {
    const invalidDates = [
      '-',
      'invalid date',
      {},
      [],
      null,
      undefined
    ]
    for (let i = 0; i < invalidDates.length; i++) {
      assert.equal(getFormattedTimeAndDate(invalidDates[i]), '-')
    }
  })
  test('should print formatted date with time', (t) => {
    // (on the 12-hour clock; ICC's own default is 24-hour)
    setTimeFormat('12h')
    t.after(() => setTimeFormat('24h'))
    const input = '2024-02-20T09:52:57.858Z'

    assert.equal(getFormattedTimeAndDate(input), '2024-02-20 [9:52:57 AM]')
  })

  test('should print formatted date with time on the 24-hour clock', (t) => {
    setTimeFormat('24h')
    t.after(() => setTimeFormat('24h'))
    const input = '2024-02-20T09:52:57.858Z'

    assert.equal(getFormattedTimeAndDate(input), '2024-02-20 [09:52:57]')
  })
})

describe('getFormattedLogTimestamp', () => {
  test('should print \'-\' for invalid date types', () => {
    const invalidDates = [
      '-',
      'invalid date',
      {},
      [],
      null,
      undefined
    ]
    for (let i = 0; i < invalidDates.length; i++) {
      assert.equal(getFormattedLogTimestamp(invalidDates[i]), '-')
    }
  })
  test('should print formatted time', (t) => {
    setTimeFormat('12h')
    t.after(() => setTimeFormat('24h'))
    const input = '2024-03-20T09:52:57.858Z'

    assert.equal(getFormattedLogTimestamp(input), '9:52:57 AM')
  })

  test('should print formatted time (with milliseconds)', (t) => {
    setTimeFormat('12h')
    t.after(() => setTimeFormat('24h'))
    const input = '2024-03-20T09:52:57.858Z'

    assert.equal(getFormattedLogTimestamp(input, true), '9:52:57.858 AM')
  })

  test('should print formatted time on the 24-hour clock', (t) => {
    setTimeFormat('24h')
    t.after(() => setTimeFormat('24h'))
    const input = '2024-03-20T09:52:57.858Z'

    assert.equal(getFormattedLogTimestamp(input), '09:52:57')
    assert.equal(getFormattedLogTimestamp(input, true), '09:52:57.858')
  })
})
