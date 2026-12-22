'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { request } = require('undici')
const { getSlotId } = require('../../lib/ids')
const {
  LOCAL_DATE_TIME_FORMAT,
  getOccurrences,
  resolveTimeWindowWinners
} = require('../../lib/planner/schedule-resolver')
const { getSchedulesInForceWhere, getClusterSlotDate, getSuggestedPods } = require('./utils')

const INSERT_BATCH_SIZE = 500

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  const {
    applicationScaleConfig: applicationScaleConfigEntity,
    timeWindowStat: timeWindowStatEntity,
    timeWindowMetricStat: timeWindowMetricStatEntity,
    appliedLimit: appliedLimitEntity,
    timeWindowDecomposition: timeWindowDecompositionEntity,
    suggestion: suggestionEntity,
    schedule: scheduleEntity
  } = app.platformatic.entities

  const { DAILY_RRULE, getFirstScopeDayTs } = require('../../lib/pattern-predictor/scope-rrules')
  const clusterTimeZone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const controlPlaneUrl = app.env.PLT_CONTROL_PLANE_URL.replace(/\/+$/, '')

  async function getApplicationIdByName (applicationName) {
    const applicationsUrl = `${controlPlaneUrl}/applications`
    const { statusCode, body } = await request(applicationsUrl, {
      query: { 'where.name.eq': applicationName }
    })
    if (statusCode !== 200) {
      await body.dump()
      throw new Error(`control-plane lookup failed (${statusCode}) for "${applicationName}"`)
    }

    const applications = await body.json()
    if (!Array.isArray(applications) || applications.length === 0) {
      const applicationNotFoundError = new Error(`application "${applicationName}" not found`)
      applicationNotFoundError.statusCode = 404
      throw applicationNotFoundError
    }

    return applications[0].id
  }

  async function insertInputsInBatches (entity, entityInputs) {
    for (
      let inputIndex = 0;
      inputIndex < entityInputs.length;
      inputIndex += INSERT_BATCH_SIZE
    ) {
      const entityInputBatch = entityInputs.slice(
        inputIndex,
        inputIndex + INSERT_BATCH_SIZE
      )
      await entity.insert({ inputs: entityInputBatch })
    }
  }

  // The applied suggestions in force (what a seed applied), in the schedule resolver's shape.
  async function getAppliedSuggestionSchedules (applicationId) {
    return scheduleEntity.find({
      fields: ['id', 'pods', 'position', 'start', 'durationMinutes', 'timeZone', 'recurrence'],
      where: {
        applicationId: { eq: applicationId },
        source: { eq: 'suggestion' },
        ...getSchedulesInForceWhere(Date.now())
      },
      paginate: false
    })
  }

  // A local day of the cluster as a UTC day (ms).
  function getClusterDayTs (ts) {
    return DateTime.fromMillis(ts, { zone: clusterTimeZone })
      .startOf('day')
      .setZone('UTC', { keepLocalTime: true })
      .toMillis()
  }

  // One time window of a suggestion's rule as a schedule: from the rule's first day on or after a cluster day (UTC ms),
  // in the cluster's zone.
  function buildAppliedSuggestionSchedule (timeWindowNumber, rrule, pods, firstDayTs) {
    const ruleDay = DateTime.fromMillis(getFirstScopeDayTs(rrule, firstDayTs), { zone: 'UTC' })
    const start = ruleDay.plus({ minutes: (timeWindowNumber - 1) * timeWindowMinutes })
    const end = start.plus({ minutes: timeWindowMinutes })
    return {
      timeZone: clusterTimeZone,
      start: start.toFormat(LOCAL_DATE_TIME_FORMAT),
      end: end.toFormat(LOCAL_DATE_TIME_FORMAT),
      recurrence: [`RRULE:${rrule}`],
      pods,
      source: 'suggestion'
    }
  }

  // The day the seeded history shows a suggestion applied: the first of its rule's past windows with a set minimum.
  // Null: the history never has it applied.
  function findSuggestionAppliedDayTs (timeWindowNumber, rrule, setMinPodsTimeWindowStarts, seededPast) {
    const ruleSchedule = {
      ...buildAppliedSuggestionSchedule(timeWindowNumber, rrule, 0, getClusterDayTs(seededPast.startTs)),
      durationMinutes: timeWindowMinutes
    }
    const occurrences = getOccurrences(ruleSchedule, seededPast.startTs, seededPast.endTs)
    const appliedOccurrence = occurrences.find(({ startTs }) => {
      return setMinPodsTimeWindowStarts.has(app.getTimeWindowStart(startTs))
    })
    return appliedOccurrence ? getClusterDayTs(appliedOccurrence.startTs) : null
  }

  // The applied suggestion that set each past window's minimum, by time window start: the schedule winning it.
  async function resolveSeededPastWinners (applicationId, seededPast) {
    const appliedSuggestionSchedules = await getAppliedSuggestionSchedules(applicationId)
    return resolveTimeWindowWinners({
      schedules: appliedSuggestionSchedules,
      rangeStartTs: seededPast.startTs,
      rangeEndTs: seededPast.endTs,
      timeWindowMinutes
    })
  }

  app.decorate('seedAppTimeWindows', async ({
    applicationName,
    windows: timeWindows,
    replace: shouldReplace = true,
    maxPods,
    applied = []
  }) => {
    const applicationId = await getApplicationIdByName(applicationName)

    if (maxPods != null) {
      const scaleConfig = await app.getScaleConfig(applicationId)
      if (scaleConfig === null) {
        const scaleConfigNotFoundError = new Error(`scale config for application "${applicationName}" not found`)
        scaleConfigNotFoundError.statusCode = 404
        throw scaleConfigNotFoundError
      }
      if (scaleConfig.minPods > maxPods) {
        const invalidScaleConfigError = new Error(
          `hard maxPods ${maxPods} is below the existing minPods ${scaleConfig.minPods}`
        )
        invalidScaleConfigError.statusCode = 400
        throw invalidScaleConfigError
      }
      await applicationScaleConfigEntity.save({
        input: {
          applicationId,
          minPods: scaleConfig.minPods,
          maxPods
        }
      })
      await app.enforceScalingLimits(applicationId)
    }

    // A window with no `pods` is a hole in the history: nothing was recorded for that slot, so no
    // stat row is written.
    const timeWindowStatInputs = timeWindows.filter(
      (timeWindow) => timeWindow.pods != null
    ).map((timeWindow) => {
      const slotStart = new Date(timeWindow.slotStart)
      const slotEnd = new Date(timeWindow.slotEnd)
      const timeWindowStatId = getSlotId(
        'stats',
        applicationId,
        slotStart
      )
      const localSlotStart = getClusterSlotDate(slotStart.getTime(), clusterTimeZone)
      const localSlotEnd = getClusterSlotDate(slotEnd.getTime(), clusterTimeZone)
      const localSlotOfDay =
        timeWindow.localSlotOfDay ?? timeWindow.slotOfDay

      return {
        id: timeWindowStatId,
        applicationId,
        slotStart,
        slotEnd,
        slotOfDay: timeWindow.slotOfDay,
        localSlotOfDay,
        localSlotStart,
        localSlotEnd,
        pods: timeWindow.pods,
        // Seeded history has no separate actual run count by default. Preserve the generated
        // demand so the demo profile is not flattened against the application's current limits.
        actualPods: timeWindow.actualPods ?? timeWindow.pods
      }
    })

    // The max ELU, heap and requests per second across the application's services, for the windows
    // that have any.
    const timeWindowMetricStatInputs = timeWindows.filter((timeWindow) => {
      return timeWindow.elu != null || timeWindow.heap != null || timeWindow.rps != null
    }).map((timeWindow) => {
      const slotStart = new Date(timeWindow.slotStart)
      const slotEnd = new Date(timeWindow.slotEnd)
      return {
        id: getSlotId('mstats', applicationId, slotStart),
        applicationId,
        slotStart,
        slotEnd,
        slotOfDay: timeWindow.slotOfDay,
        localSlotOfDay: timeWindow.localSlotOfDay ?? timeWindow.slotOfDay,
        localSlotStart: getClusterSlotDate(slotStart.getTime(), clusterTimeZone),
        localSlotEnd: getClusterSlotDate(slotEnd.getTime(), clusterTimeZone),
        elu: timeWindow.elu ?? null,
        heap: timeWindow.heap ?? null,
        rps: timeWindow.rps ?? null
      }
    })

    const now = new Date()
    const setMinPodsTimeWindows = timeWindows.filter((timeWindow) => {
      return timeWindow.setMinPods != null && new Date(timeWindow.slotEnd) <= now
    })
    const setMinPodsTimeWindowStarts = new Set(setMinPodsTimeWindows.map((timeWindow) => {
      return app.getTimeWindowStart(new Date(timeWindow.slotStart).getTime())
    }))
    // The seeded history's past, on the cluster's time window grid: from its first window to the current one.
    const slotStartTss = timeWindows.map((timeWindow) => new Date(timeWindow.slotStart).getTime())
    const seededPastEndTs = app.getTimeWindowStart(now.getTime())
    const seededPast = {
      startTs: slotStartTss.length > 0 ? app.getTimeWindowStart(Math.min(...slotStartTss)) : seededPastEndTs,
      endTs: seededPastEndTs
    }
    const hasSeededPast = seededPast.startTs < seededPast.endTs

    if (shouldReplace) {
      await Promise.all([
        appliedLimitEntity.delete({
          where: {
            applicationId: { eq: applicationId },
            windowStart: { lt: now }
          },
          fields: ['windowStart']
        }),
        // the model read from the replaced history
        timeWindowDecompositionEntity.delete({
          where: { applicationId: { eq: applicationId } },
          fields: ['id']
        }),
        timeWindowStatEntity.delete({
          where: { applicationId: { eq: applicationId } },
          fields: ['id']
        }),
        timeWindowMetricStatEntity.delete({
          where: { applicationId: { eq: applicationId } },
          fields: ['id']
        })
      ])
    }

    await insertInputsInBatches(timeWindowStatEntity, timeWindowStatInputs)
    await insertInputsInBatches(timeWindowMetricStatEntity, timeWindowMetricStatInputs)

    // (not auto-applied: the seed's batch decides the applied suggestions)
    const categoryThresholds = await app.updateApplicationPredictions(applicationId)

    // A pattern the model did not find in this history has no suggestion to apply. With `minPods`,
    // it is applied at that value, what the model suggested back then; else at the model's own
    // pods, as auto-apply applies it. It is applied from the day the history first has its minimum
    // set (so the past shows the schedule), or from today when the history never does.
    const todayTs = getClusterDayTs(now.getTime())
    const createdScheduleOperations = []
    // (every-day ones first, as auto-apply makes them: a deviation then goes over one)
    const orderedApplied = applied.toSorted((a, b) => {
      return Number(b.rrule === DAILY_RRULE) - Number(a.rrule === DAILY_RRULE)
    })
    for (const { timeWindowNumber, rrule, minPods } of orderedApplied) {
      const [suggestion] = await suggestionEntity.find({
        fields: ['minPods'],
        where: {
          applicationId: { eq: applicationId },
          timeWindowNumber: { eq: timeWindowNumber },
          rrule: { eq: rrule }
        },
        limit: 1
      })
      if (!suggestion) continue
      const suggestedMinPods = minPods ?? suggestion.minPods
      const pods = getSuggestedPods({ minPods: suggestedMinPods })
      const appliedDayTs = hasSeededPast
        ? findSuggestionAppliedDayTs(timeWindowNumber, rrule, setMinPodsTimeWindowStarts, seededPast)
        : null
      const firstDayTs = appliedDayTs ?? todayTs
      const schedule = buildAppliedSuggestionSchedule(timeWindowNumber, rrule, pods, firstDayTs)
      createdScheduleOperations.push({ op: 'create', schedule, placement: 'suggestion' })
    }
    // Updates the application's plan too; changes applied suggestions as auto-apply does. What an
    // earlier seed applied belongs to the history replaced here: the applied suggestions in force
    // read under the batch's lock. While auto-applied, they are kept under all the user's own (as
    // a user's batch)
    await app.saveBuiltScheduleOperations(applicationId, async (schedulesInForce, tx) => {
      const deletedScheduleOperations = []
      for (const { id, source } of schedulesInForce) {
        if (shouldReplace && source === 'suggestion') {
          deletedScheduleOperations.push({ op: 'delete', id })
        }
      }
      const { planner: plannerSettings } = await app.getApplicationSettings(applicationId, tx)
      const prioritizedScheduleOperations = plannerSettings.autoApplySuggestions
        ? [{ op: 'prioritize-suggestions' }]
        : []
      return [
        ...deletedScheduleOperations,
        ...createdScheduleOperations,
        ...prioritizedScheduleOperations
      ]
    })

    // What was set over the seeded history, where it was not the application's hard limits, with
    // the applied suggestion that set it (none: set by hand).
    const seededPastWinners = createdScheduleOperations.length > 0 && hasSeededPast
      ? await resolveSeededPastWinners(applicationId, seededPast)
      : new Map()
    const appliedLimitInputs = setMinPodsTimeWindows.map((timeWindow) => {
      const windowStart = new Date(timeWindow.slotStart)
      const seededPastWinner = seededPastWinners.get(app.getTimeWindowStart(windowStart.getTime()))
      return {
        applicationId,
        windowStart,
        minPods: timeWindow.setMinPods,
        scheduleId: seededPastWinner?.scheduleId ?? null
      }
    })
    await insertInputsInBatches(appliedLimitEntity, appliedLimitInputs)

    return {
      applicationId,
      maxPods,
      inserted: timeWindowStatInputs.length,
      metricsInserted: timeWindowMetricStatInputs.length,
      applied: createdScheduleOperations.length,
      thresholds: categoryThresholds
    }
  })
}, {
  name: 'seed',
  dependencies: [
    'env',
    'application-settings',
    'category-thresholds',
    'pattern-predictor',
    'scale-config',
    'plan-enforcer',
    'schedules'
  ]
})
