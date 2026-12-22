'use strict'

// Suggestion stretches auto-applied as schedules. An applied suggestion (a schedule with source
// 'suggestion') that exactly matches a stretch (its timezone, start time, hours, rule and pods, in
// force from the stretch's next occurrence) is kept, moved only in the priorities; every other one
// is deleted, a partly applied one too, and each stretch no applied suggestion matches is created.
// The user's own schedules are never changed. A new one is put in the priorities as one applied by
// hand in the UI (schedule-priorities.js); then every applied suggestion is moved under all the
// user's own.
//
// Local times ('YYYY-MM-DDTHH:mm:ss' in the stretch's timezone) are moved in local time, as the
// scaler reads them.

const { DateTime } = require('luxon')
const {
  getOccurrences,
  getLocalMinutesBetween,
  shiftLocalDateTime
} = require('./schedule-resolver')

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
// As far ahead as a suggestion is applied from
const SEARCH_MS = 400 * DAY_MS

// The schedule a suggestion stretch is applied as: from its occurrence running now or the next one
// (a running one from its own start), its rule, hours and pods, in the stretch's timezone (the
// cluster's), an applied suggestion
function buildScheduleFromSuggestion ({ suggestionStretch, now }) {
  const { timeZone, recurrence, pods } = suggestionStretch
  const stretchMinutes = getLocalMinutesBetween(suggestionStretch.start, suggestionStretch.end)
  const timedStretch = { ...suggestionStretch, durationMinutes: stretchMinutes }
  const [firstOccurrence] = getOccurrences(timedStretch, now, now + SEARCH_MS)
  // (its day, at the rule's start time: an hour a clock change skips kept as written)
  const occurrenceDay = DateTime.fromMillis(firstOccurrence.startTs, { zone: timeZone }).toISODate()
  const start = `${occurrenceDay}T${suggestionStretch.start.slice(11)}`
  const end = shiftLocalDateTime(start, stretchMinutes)
  return { source: 'suggestion', timeZone, start, end, recurrence, pods }
}

// Whether an applied suggestion is exactly the schedule a stretch is applied as, from it on
function isMatchingSchedule (appliedSchedule, suggestedSchedule) {
  const { start, end, timeZone, recurrence, pods } = appliedSchedule
  return timeZone === suggestedSchedule.timeZone &&
    pods === suggestedSchedule.pods &&
    start <= suggestedSchedule.start &&
    start.slice(11) === suggestedSchedule.start.slice(11) &&
    getLocalMinutesBetween(start, end) ===
      getLocalMinutesBetween(suggestedSchedule.start, suggestedSchedule.end) &&
    recurrence.join('\n') === suggestedSchedule.recurrence.join('\n')
}

// What auto-applying the suggestions sends (the schedules' batch): a delete for each applied
// suggestion no stretch matches, then, every-day stretches first, a create for each stretch no
// applied suggestion matches, placed as a suggestion applied (schedule-priorities.js
// getPlacedPosition). `suggestionStretches`: as app.getSuggestionStretches gives them;
// `schedules`: those in force, in the API's shape without their tags (as
// app.saveBuiltScheduleOperations gives them).
function buildSuggestionScheduleOperations ({ suggestionStretches, schedules, now }) {
  const orderedStretches = suggestionStretches.toSorted((stretch, otherStretch) => {
    return stretch.priority - otherStretch.priority
  })
  const matchedSchedules = new Set()
  const suggestedSchedules = []
  for (const suggestionStretch of orderedStretches) {
    const suggestedSchedule = buildScheduleFromSuggestion({ suggestionStretch, now })
    const matchingSchedule = schedules.find((schedule) => {
      return schedule.source === 'suggestion' &&
        !matchedSchedules.has(schedule) &&
        isMatchingSchedule(schedule, suggestedSchedule)
    })
    if (matchingSchedule) {
      matchedSchedules.add(matchingSchedule)
    } else {
      suggestedSchedules.push(suggestedSchedule)
    }
  }

  const scheduleOperations = []
  for (const schedule of schedules) {
    if (schedule.source === 'suggestion' && !matchedSchedules.has(schedule)) {
      scheduleOperations.push({ op: 'delete', id: schedule.id })
    }
  }
  for (const suggestedSchedule of suggestedSchedules) {
    scheduleOperations.push({ op: 'create', schedule: suggestedSchedule, placement: 'suggestion' })
  }
  return scheduleOperations
}

module.exports = {
  buildScheduleFromSuggestion,
  buildSuggestionScheduleOperations
}
