'use strict'

const { DateTime } = require('luxon')

function getClusterDate (timestamp, clusterTimezone) {
  return DateTime.fromMillis(timestamp, { zone: clusterTimezone })
}

function getLocalTimeSlotOfDay (timeSlotStart, timeSlotDurationMs, clusterTimezone) {
  const localTimeSlotStart = getClusterDate(timeSlotStart, clusterTimezone)
  const timeSlotMinutes = timeSlotDurationMs / 60000
  const minutesIntoDay = localTimeSlotStart.hour * 60 + localTimeSlotStart.minute
  return Math.floor(minutesIntoDay / timeSlotMinutes) + 1
}

function getLocalSlotDate (timestamp, clusterTimezone) {
  const localDateTime = getClusterDate(timestamp, clusterTimezone)
  const localTs = Date.UTC(
    localDateTime.year,
    localDateTime.month - 1,
    localDateTime.day,
    localDateTime.hour,
    localDateTime.minute,
    localDateTime.second,
    localDateTime.millisecond
  )
  return new Date(localTs)
}

module.exports = {
  getClusterDate,
  getLocalTimeSlotOfDay,
  getLocalSlotDate
}
