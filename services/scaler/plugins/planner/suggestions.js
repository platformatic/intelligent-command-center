'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { getSuggestedPods, acquireTransactionLock } = require('./utils')
const {
  LOCAL_DATE_TIME_FORMAT,
  shiftLocalDateTime
} = require('../../lib/planner/schedule-resolver')
const { buildSuggestionScheduleOperations } = require('../../lib/planner/suggestion-applier')
const { buildSuggestionsUnderUserPriorities } = require('../../lib/planner/schedule-priorities')

// Suggestions are the model's output only: one row per time window and rule (every day, or a deviation for a
// weekday or a day of the month). Nothing marks one as taken: schedules are what runs. Read grouped into stretches:
// neighbouring windows with the same rule, value and confidence. Deviations below the application's minimum confidence
// are dropped; every day's are always there: the best value known.
//
// An application with auto-apply on gets its suggestions at its minimum confidence applied as schedules (as the UI
// applies them, see lib/planner/suggestion-applier.js) after each model run, and when the setting changes.
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 }
const DAILY_PRIORITY = 0
const DEVIATION_PRIORITY = 10
const DAY_MINUTES = 24 * 60

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  let scopeRRules
  try {
    scopeRRules = require('../../lib/pattern-predictor/scope-rrules')
  } catch {
    throw new Error(
      'The pattern scaling algorithm is not available in the OSS version of ICC. ' +
      'Please set PLT_SCALER_ALGORITHM_VERSION to "v1" or upgrade to the commercial version.'
    )
  }
  const { DAILY_RRULE, getFirstScopeDayTs } = scopeRRules

  const { db, sql, entities } = app.platformatic
  const clusterTimeZone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const timeWindowsPerDay = 24 * 60 / timeWindowMinutes

  // A time window's suggestions replaced by the model's; a rule the model keeps keeps its starts_on.
  app.decorate('saveTimeWindowSuggestions', async (applicationId, timeWindowNumber, suggestions, now = Date.now()) => {
    const today = DateTime.fromMillis(now, { zone: clusterTimeZone }).toISODate()
    await db.tx(async (tx) => {
      // Two model runs replacing the window at once (one on another instance too): the later one
      // waits, then replaces the rows the first saved
      await acquireTransactionLock(`suggestions:${applicationId}`, tx, sql)
      const savedSuggestions = await entities.suggestion.find({
        fields: ['rrule', 'startsOn'],
        where: { applicationId: { eq: applicationId }, timeWindowNumber: { eq: timeWindowNumber } },
        paginate: false,
        tx
      })
      const startsOnByRrule = new Map(savedSuggestions.map(({ rrule, startsOn }) => [rrule, startsOn]))
      await entities.suggestion.delete({
        where: { applicationId: { eq: applicationId }, timeWindowNumber: { eq: timeWindowNumber } },
        fields: ['id'],
        tx
      })
      const suggestionInputs = suggestions.map((suggestion) => ({
        applicationId,
        timeWindowNumber,
        rrule: suggestion.rrule,
        minPods: suggestion.unclampedValue,
        confidence: suggestion.confidence,
        startsOn: startsOnByRrule.get(suggestion.rrule) ?? today
      }))
      if (suggestionInputs.length > 0) {
        await entities.suggestion.insert({ inputs: suggestionInputs, tx })
      }
    })
  })

  // The suggestion stretches: every day's, and the deviations at `minConfidence` or above
  app.decorate('getSuggestionStretches', async (applicationId, minConfidence, tx) => {
    const suggestions = await entities.suggestion.find({
      fields: ['timeWindowNumber', 'rrule', 'minPods', 'confidence', 'startsOn'],
      where: { applicationId: { eq: applicationId } },
      paginate: false,
      tx
    })
    const minConfidenceRank = CONFIDENCE_RANK[minConfidence]
    const confidentSuggestions = suggestions.filter(({ rrule, confidence }) => {
      return rrule === DAILY_RRULE || CONFIDENCE_RANK[confidence] >= minConfidenceRank
    })
    const suggestionsByRrule = Map.groupBy(confidentSuggestions, ({ rrule }) => rrule)

    const suggestionStretches = []
    for (const [rrule, ruleSuggestions] of suggestionsByRrule) {
      for (const stretchSuggestions of buildSuggestionStretches(rrule, ruleSuggestions)) {
        const firstSuggestion = stretchSuggestions[0]
        // The stretch holds from when its last window joined the rule, on the rule's first day since.
        let startsOn = firstSuggestion.startsOn
        for (const suggestion of stretchSuggestions) {
          if (suggestion.startsOn > startsOn) {
            startsOn = suggestion.startsOn
          }
        }
        const startsOnTs = DateTime.fromISO(startsOn, { zone: 'utc' }).toMillis()
        // (its times in local time from the day's midnight, so a DST day does not move
        // window N off its hour)
        const startDayTs = getFirstScopeDayTs(rrule, startsOnTs)
        const startDayMidnight = DateTime.fromMillis(startDayTs, { zone: 'utc' })
          .toFormat(LOCAL_DATE_TIME_FORMAT)
        const startMinutes = (firstSuggestion.timeWindowNumber - 1) * timeWindowMinutes
        const endMinutes = startMinutes + stretchSuggestions.length * timeWindowMinutes
        // (over midnight: from the day before, so its windows past midnight hold on that first
        // day too; the day before's, before midnight, are past)
        const dayShiftMinutes = endMinutes > DAY_MINUTES ? -DAY_MINUTES : 0
        const start = shiftLocalDateTime(startDayMidnight, startMinutes + dayShiftMinutes)
        const end = shiftLocalDateTime(startDayMidnight, endMinutes + dayShiftMinutes)
        suggestionStretches.push({
          timeZone: clusterTimeZone,
          start,
          end,
          recurrence: [`RRULE:${rrule}`],
          // (the model's own value, not clamped: applied, it takes effect once the limits allow it)
          pods: getSuggestedPods(firstSuggestion),
          confidence: firstSuggestion.confidence,
          priority: rrule === DAILY_RRULE ? DAILY_PRIORITY : DEVIATION_PRIORITY
        })
      }
    }
    return suggestionStretches.toSorted((a, b) => a.start.localeCompare(b.start))
  })

  // With auto-apply on, the suggestions at the application's minimum confidence applied. Only the leader applies, so
  // two instances never apply the same suggestion; another instance notifies the leader.
  //
  // They are applied in one batch built from the settings, the stretches and the schedules in force
  // read under the batch's lock (an auto-apply or a user's edit at the same time waits for it), so
  // the last auto-apply acts on the last settings. An applied suggestion exactly matching a stretch
  // is kept, every other one deleted, and the stretches not applied created; the user's own
  // schedules are never changed. Then every applied suggestion, a kept one too, is moved under all
  // the user's own.
  app.decorate('autoApplySuggestions', async (applicationId) => {
    if (app.notifySuggestionsAutoApply && !app.isScalerLeader()) {
      await app.notifySuggestionsAutoApply(applicationId)
      return
    }
    const now = Date.now()
    const createdScheduleIds = await app.saveBuiltScheduleOperations(
      applicationId,
      async (schedulesInForce, tx) => {
        const { planner: plannerSettings } = await app.getApplicationSettings(applicationId, tx)
        if (!plannerSettings.autoApplySuggestions) {
          return []
        }
        const suggestionStretches = await app.getSuggestionStretches(
          applicationId,
          plannerSettings.suggestionMinConfidence,
          tx
        )
        const scheduleOperations = buildSuggestionScheduleOperations({
          suggestionStretches,
          schedules: schedulesInForce,
          now
        })
        // (nothing to change: nothing saved, the plan not rebuilt)
        const prioritizedIds = buildSuggestionsUnderUserPriorities(schedulesInForce)
        if (scheduleOperations.length === 0 && !prioritizedIds) {
          return []
        }
        return [...scheduleOperations, { op: 'prioritize-suggestions' }]
      },
      now
    )
    if (createdScheduleIds.length > 0) {
      app.log.info({ applicationId, createdScheduleIds }, 'suggestions auto-applied')
    }
  })

  function canJoinSuggestions (suggestion, nextSuggestion) {
    // (0 and 1 joined: both suggest a pod)
    return getSuggestedPods(suggestion) === getSuggestedPods(nextSuggestion) &&
      suggestion.confidence === nextSuggestion.confidence
  }

  // One rule's rows as stretches of neighbouring time windows that join, each its rows. Every day's
  // stretch ending at the day's last window and its stretch starting at the first are one stretch
  // over midnight; a deviation's windows belong to its own day, so its first and last windows never
  // join.
  function buildSuggestionStretches (rrule, ruleSuggestions) {
    const sortedSuggestions = ruleSuggestions.toSorted((a, b) => a.timeWindowNumber - b.timeWindowNumber)
    const stretches = []
    for (const suggestion of sortedSuggestions) {
      const lastStretch = stretches.at(-1)
      const lastSuggestion = lastStretch?.at(-1)
      const isNextTimeWindow = lastSuggestion?.timeWindowNumber === suggestion.timeWindowNumber - 1
      if (isNextTimeWindow && canJoinSuggestions(lastSuggestion, suggestion)) {
        lastStretch.push(suggestion)
      } else {
        stretches.push([suggestion])
      }
    }
    const firstStretch = stretches[0]
    const lastStretch = stretches.at(-1)
    const isJoinedOverMidnight = rrule === DAILY_RRULE &&
      stretches.length > 1 &&
      firstStretch[0].timeWindowNumber === 1 &&
      lastStretch.at(-1).timeWindowNumber === timeWindowsPerDay &&
      canJoinSuggestions(lastStretch.at(-1), firstStretch[0])
    if (isJoinedOverMidnight) {
      stretches.shift()
      lastStretch.push(...firstStretch)
    }
    return stretches
  }
}, {
  name: 'suggestions',
  dependencies: ['env', 'application-settings', 'schedules']
})
