'use strict'

const { DateTime } = require('luxon')

// A schedule's name made from its days and hours, as the UI makes it (planner/scheduleName.js
// getScheduleName) and as names are on cloud platforms: lowercase words joined with dashes, no number
// ("daily-evening", "friday-evening", "dec-25-daytime"). Read in its own timezone: every user gets the same.

const DAY_MINUTES = 24 * 60
const WEEKDAYS = 'MO,TU,WE,TH,FR'
const WEEKEND_DAYS = 'SA,SU'
const DAY_NAMES = { MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday', SU: 'sunday' }
const ORDINAL_SUFFIXES = { 1: 'st', 2: 'nd', 3: 'rd' }

function formatOrdinal (number) {
  const isTeen = number % 100 > 10 && number % 100 < 14
  return `${number}${isTeen ? 'th' : ORDINAL_SUFFIXES[number % 10] ?? 'th'}`
}

// Its days: daily, weekdays, weekends, friday, monthly-15th, dec-25 (once), repeating (any other rule)
function getDaysWord (recurrence, start) {
  const ruleLine = recurrence.find((line) => line.startsWith('RRULE:'))
  if (!ruleLine) {
    return start.toFormat('LLL-d').toLowerCase()
  }
  const ruleParts = Object.fromEntries(ruleLine.slice('RRULE:'.length).split(';').map((part) => part.split('=')))
  if (ruleParts.INTERVAL && ruleParts.INTERVAL !== '1') {
    return 'repeating'
  }
  const byDays = ruleParts.BYDAY?.split(',').sort((day, otherDay) => {
    return Object.keys(DAY_NAMES).indexOf(day) - Object.keys(DAY_NAMES).indexOf(otherDay)
  }).join(',')
  if (ruleParts.FREQ === 'DAILY' && !byDays) {
    return 'daily'
  }
  if (ruleParts.FREQ === 'WEEKLY' && byDays === WEEKDAYS) {
    return 'weekdays'
  }
  if (ruleParts.FREQ === 'WEEKLY' && byDays === WEEKEND_DAYS) {
    return 'weekends'
  }
  if (ruleParts.FREQ === 'WEEKLY' && DAY_NAMES[byDays]) {
    return DAY_NAMES[byDays]
  }
  if (ruleParts.FREQ === 'MONTHLY' && /^\d+$/.test(ruleParts.BYMONTHDAY ?? '')) {
    return `monthly-${formatOrdinal(Number(ruleParts.BYMONTHDAY))}`
  }
  return 'repeating'
}

// Its hours: night, morning, afternoon, evening, overnight, daytime, business-hours, all-day
function getTimeWord (startMinutes, endMinutes, daysWord) {
  if (endMinutes - startMinutes >= DAY_MINUTES) {
    return 'all-day'
  }
  if (endMinutes > DAY_MINUTES) {
    return 'overnight'
  }
  if (daysWord === 'weekdays' && startMinutes === 9 * 60 && endMinutes === 17 * 60) {
    return 'business-hours'
  }
  if (endMinutes <= 6 * 60) {
    return 'night'
  }
  if (startMinutes >= 6 * 60 && endMinutes <= 12 * 60) {
    return 'morning'
  }
  if (startMinutes >= 12 * 60 && endMinutes <= 17 * 60) {
    return 'afternoon'
  }
  if (startMinutes >= 17 * 60) {
    return 'evening'
  }
  return 'daytime'
}

// `schedule`: { start (local), timeZone, durationMinutes, recurrence }
function getScheduleName ({ start, timeZone, durationMinutes, recurrence }) {
  const startDateTime = DateTime.fromISO(start, { zone: timeZone })
  const startMinutes = startDateTime.hour * 60 + startDateTime.minute
  const daysWord = getDaysWord(recurrence, startDateTime)
  return `${daysWord}-${getTimeWord(startMinutes, startMinutes + durationMinutes, daysWord)}`
}

// The name, or, when another schedule has it (`takenNames`), the first free of name-2, name-3…
function getUniqueName (name, takenNames) {
  const takenNameSet = new Set(takenNames)
  let uniqueName = name
  for (let number = 2; takenNameSet.has(uniqueName); number++) {
    uniqueName = `${name}-${number}`
  }
  return uniqueName
}

module.exports = { getScheduleName, getUniqueName }
