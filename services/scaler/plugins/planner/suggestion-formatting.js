'use strict'

const { DateTime } = require('luxon')

function getTimezoneOffsetMinutes (timezone, timestamp) {
  return DateTime.fromMillis(timestamp, { zone: timezone }).offset
}

function formatTimezoneOffset (offsetMinutes) {
  const sign = offsetMinutes < 0 ? '-' : '+'
  const absoluteOffsetMinutes = Math.abs(offsetMinutes)
  const hours = Math.floor(absoluteOffsetMinutes / 60)
  const minutes = absoluteOffsetMinutes % 60
  return `UTC${sign}${hours}${minutes ? ':' + String(minutes).padStart(2, '0') : ''}`
}

function formatClock (totalMinutes) {
  const normalizedMinutes = ((totalMinutes % 1440) + 1440) % 1440
  const hours = Math.floor(normalizedMinutes / 60)
  const minutes = normalizedMinutes % 60
  const period = hours < 12 ? 'AM' : 'PM'
  const twelveHourClock = hours % 12 === 0 ? 12 : hours % 12
  return minutes === 0
    ? `${twelveHourClock} ${period}`
    : `${twelveHourClock}:${String(minutes).padStart(2, '0')} ${period}`
}

function formatSuggestionWhen (
  when,
  timeWindowNumber,
  timeWindowMinutes,
  clusterTimezone,
  clientTimezone,
  timestamp = Date.now()
) {
  const clusterOffsetMinutes = getTimezoneOffsetMinutes(
    clusterTimezone,
    timestamp
  )
  const clientOffsetMinutes = getTimezoneOffsetMinutes(
    clientTimezone,
    timestamp
  )
  const timezoneOffsetDifference = clientOffsetMinutes - clusterOffsetMinutes
  if (timezoneOffsetDifference === 0) return { when, whenLocal: when }

  const timeWindowStartMinutes = (timeWindowNumber - 1) * timeWindowMinutes
  const clientTimeWindowStartMinutes = timeWindowStartMinutes +
    timezoneOffsetDifference
  const clientDayOffset = Math.floor(clientTimeWindowStartMinutes / 1440)
  const dayLabel = clientDayOffset === 1
    ? ', next day'
    : clientDayOffset === -1
      ? ', previous day'
      : ''
  const clientTimeWindowEndMinutes = clientTimeWindowStartMinutes +
    timeWindowMinutes
  const clientTimeWindow = `${formatClock(clientTimeWindowStartMinutes)} – ` +
    formatClock(clientTimeWindowEndMinutes)
  const clusterTimezoneOffset = formatTimezoneOffset(clusterOffsetMinutes)
  const clientTimezoneOffset = formatTimezoneOffset(clientOffsetMinutes)
  const clusterWhen = when
    ? `${when} (cluster, ${clusterTimezoneOffset})`
    : when

  return {
    when: clusterWhen,
    whenLocal: `↳ your time: ${clientTimeWindow}${dayLabel} (${clientTimezoneOffset})`
  }
}

module.exports = {
  formatSuggestionWhen,
  getTimezoneOffsetMinutes,
  formatTimezoneOffset
}
