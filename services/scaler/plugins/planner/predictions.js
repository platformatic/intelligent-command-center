'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { setTimeout: sleep } = require('node:timers/promises')
const { getSlotId } = require('../../lib/ids')
const { getClusterDate } = require('./utils')
const { retry } = require('../utils')

const MINUTES_PER_DAY = 24 * 60
const MS_PER_DAY = MINUTES_PER_DAY * 60 * 1000
const TIME_WINDOW_HISTORY_DAYS = 365
const PREDICTIONS_CHECK_INTERVAL_MS = 60_000
const PREDICTIONS_UPDATE_RETRIES = 5
const PREDICTIONS_UPDATE_MIN_TIMEOUT_MS = 1_000
const PREDICTIONS_UPDATE_MAX_TIMEOUT_MS = 30_000

function createPredictionUpdater (app) {
  let patternPredictor
  try {
    patternPredictor = require('../../lib/pattern-predictor')
  } catch {
    throw new Error(
      'The pattern scaling algorithm is not available in the OSS version of ICC. ' +
      'Please set PLT_SCALER_ALGORITHM_VERSION to "v1" or upgrade to the commercial version.'
    )
  }

  const { generateScalingSuggestions } = patternPredictor
  const { sql, db } = app.platformatic

  const timeWindowDurationMs = app.env.PLT_SCALER_TIME_WINDOW_MINUTES * 60 * 1000
  const timeWindowCountPerDay = MS_PER_DAY / timeWindowDurationMs
  const timeWindowPercentile = app.env.PLT_SCALER_PATTERN_PERCENTILE
  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const predictionHorizonDays = app.env.PLT_SCALER_PATTERN_PREDICTION_DAYS
  const suggestionOccurrencesLimit = app.env.PLT_SCALER_SUGGESTION_OCCURRENCES_LIMIT
  const enabled = app.env.PLT_SCALER_SCHEDULER_ENABLED

  let controller = null
  let closed = false

  // Model applications sequentially because each calculation is memory-intensive. A failure still
  // does not prevent the remaining applications from being updated.
  async function updatePredictions () {
    const applicationRows = await db.query(
      sql`SELECT DISTINCT application_id AS "applicationId" FROM time_window_stats`
    )

    let failedApplicationsCount = 0
    for (const { applicationId } of applicationRows) {
      try {
        await predictionUpdater.updateApplicationPredictions(applicationId)
      } catch (err) {
        failedApplicationsCount++
        app.log.error({ err, applicationId }, 'application prediction update failed')
      }
    }

    if (failedApplicationsCount > 0) {
      throw new Error(`prediction regeneration failed for ${failedApplicationsCount} application(s)`)
    }

    app.log.info({ applications: applicationRows.length }, 'prediction update complete')
  }

  async function updateApplicationPredictions (applicationId) {
    const now = Date.now()
    const historyStartTs = getHistoryStartTs(now, clusterTimezone)

    const scaleConfig = await app.getScaleConfig(applicationId)
    const minPods = scaleConfig?.minPods ?? null
    const maxPods = scaleConfig?.maxPods ?? null

    for (let timeWindowNumber = 1; timeWindowNumber <= timeWindowCountPerDay; timeWindowNumber++) {
      const timeWindowSamples = await getAppTimeWindowSamplesByNumber(
        applicationId,
        timeWindowNumber,
        historyStartTs
      )

      if (timeWindowSamples.length === 0) {
        await app.replaceAppTimeWindowSuggestions(applicationId, timeWindowNumber, [])
        continue
      }

      const { predictions, suggestions } = generateScalingSuggestions({
        timeWindowSamples,
        timeWindowNumber,
        timeWindowDurationMs,
        timeWindowCountPerDay,
        predictionHorizonDays,
        suggestionOccurrencesLimit,
        clusterTimezone,
        minPods,
        maxPods
      })

      await Promise.all([
        replaceAppTimeWindowPredictions(
          applicationId,
          timeWindowNumber,
          predictions
        ),
        app.replaceAppTimeWindowSuggestions(
          applicationId,
          timeWindowNumber,
          suggestions
        )
      ])
    }

    await app.updateTimeWindowCategories(applicationId)
  }

  function getAppTimeWindowSamplesByNumber (
    applicationId,
    timeWindowNumber,
    historyStartTs
  ) {
    const historyStartDate = new Date(historyStartTs)

    return db.query(sql`
      SELECT DISTINCT ON (local_slot_start)
        local_slot_start AS date,
        pods AS "value"
      FROM time_window_stats
      WHERE application_id = ${applicationId}
        AND local_slot_of_day = ${timeWindowNumber}
        AND local_slot_start >= ${historyStartDate}
      ORDER BY local_slot_start, slot_start
    `)
  }

  function getHistoryStartTs (timestamp, clusterTimezone) {
    const historyStart = DateTime.fromMillis(timestamp, { zone: clusterTimezone })
      .startOf('day')
      .minus({ days: TIME_WINDOW_HISTORY_DAYS })
    return Date.UTC(historyStart.year, historyStart.month - 1, historyStart.day)
  }

  // Upsert one window's batch of daily predictions by its deterministic ids.
  // Raw SQL: ON CONFLICT upsert is not expressible through the entity API.
  function replaceAppTimeWindowPredictions (applicationId, timeWindowNumber, predictions) {
    const predictionValues = sql.join(
      // id is derived from (application_id, slot_start) — see lib/ids.js. The DB has no id default.
      predictions.map((prediction) => sql`(
        ${getSlotId('pred', applicationId, prediction.slotStart)},
        ${applicationId}, ${prediction.slotStart}, ${prediction.slotEnd},
        ${timeWindowNumber}, ${timeWindowPercentile}, ${prediction.predictedPods})`),
      sql`, `
    )
    return db.query(sql`
      INSERT INTO time_window_predictions
        (id, application_id, slot_start, slot_end, slot_of_day, percentile, predicted_pods)
      VALUES ${predictionValues}
      ON CONFLICT (id) DO UPDATE SET
        slot_end = EXCLUDED.slot_end,
        slot_of_day = EXCLUDED.slot_of_day,
        percentile = EXCLUDED.percentile,
        predicted_pods = EXCLUDED.predicted_pods
    `)
  }

  function updatePredictionsWithRetry (signal) {
    return retry(predictionUpdater.updatePredictions, {
      retries: PREDICTIONS_UPDATE_RETRIES,
      minTimeout: PREDICTIONS_UPDATE_MIN_TIMEOUT_MS,
      maxTimeout: PREDICTIONS_UPDATE_MAX_TIMEOUT_MS,
      onError: (err, retryDetails) => {
        app.log.error(
          { err, ...retryDetails },
          'predictions update attempt failed'
        )
      },
      signal
    })
  }

  async function startPredictionUpdates () {
    if (!enabled || closed) return
    if (controller && !controller.signal.aborted) return

    controller = new AbortController()
    app.log.info('Starting prediction updates')

    const { signal } = controller
    let nextPredictionsUpdateAt = null

    while (!signal.aborted) {
      const now = Date.now()

      if (!nextPredictionsUpdateAt || now >= nextPredictionsUpdateAt) {
        try {
          await updatePredictionsWithRetry(signal)
        } catch (err) {
          app.log.error({ err }, 'prediction updates failed')
        }

        nextPredictionsUpdateAt = getClusterDate(now, clusterTimezone)
          .plus({ days: 1 })
          .startOf('day')
          .toMillis()
      }

      try {
        const offset = Date.now() % PREDICTIONS_CHECK_INTERVAL_MS
        const timeout = PREDICTIONS_CHECK_INTERVAL_MS - offset
        await sleep(timeout, null, { signal })
      } catch {
        return
      }
    }
  }

  function stopPredictionUpdates () {
    if (!controller) return
    controller.abort()
    controller = null
  }

  function closePredictionUpdates () {
    closed = true
    stopPredictionUpdates()
  }

  const predictionUpdater = {
    updatePredictions,
    updateApplicationPredictions,
    updatePredictionsWithRetry,
    startPredictionUpdates,
    stopPredictionUpdates,
    closePredictionUpdates
  }

  return predictionUpdater
}

async function predictionsPlugin (app) {
  const algorithmVersion = app.env.PLT_SCALER_ALGORITHM_VERSION
  if (algorithmVersion === 'v1') {
    app.log.info({ algorithmVersion }, '[Pattern Predictor] Skipped - algorithm version is v1')
    return
  }

  const predictionUpdater = createPredictionUpdater(app)

  app.decorate('startPredictionUpdates', predictionUpdater.startPredictionUpdates)
  app.decorate('stopPredictionUpdates', predictionUpdater.stopPredictionUpdates)
  app.decorate('updateApplicationPredictions', predictionUpdater.updateApplicationPredictions)

  app.addHook('onClose', async () => {
    predictionUpdater.closePredictionUpdates()
  })
}

const plugin = fp(predictionsPlugin, {
  name: 'pattern-predictor',
  dependencies: [
    'env',
    'time-window-categories',
    'scale-config',
    'suggestions'
  ]
})

module.exports = plugin
module.exports.createPredictionUpdater = createPredictionUpdater
