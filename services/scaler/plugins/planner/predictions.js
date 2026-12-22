'use strict'

const fp = require('fastify-plugin')
const { setTimeout: sleep } = require('node:timers/promises')
const { getClusterDate } = require('./utils')
const { retry } = require('../utils')
const errors = require('../../lib/errors')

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
  const { sql, db, entities } = app.platformatic
  const timeWindowDecompositionEntity = entities.timeWindowDecomposition

  const timeWindowDurationMs = app.env.PLT_SCALER_TIME_WINDOW_MINUTES * 60 * 1000
  const timeWindowCountPerDay = MS_PER_DAY / timeWindowDurationMs
  const clusterTimeZone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  // (the env var named after the scheduler the planner replaced: it gates the plan enforcer too)
  const isPredictionUpdatesEnabled = app.env.PLT_SCALER_SCHEDULER_ENABLED

  let controller = null
  let closed = false

  // The model run over an application's history, then its suggestions auto-applied, best effort: a
  // failed auto-apply does not fail the model run, the next one applies what is still suggested
  async function updateAndAutoApplyPredictions (applicationId) {
    await predictionUpdater.updateApplicationPredictions(applicationId)
    try {
      await app.autoApplySuggestions(applicationId)
    } catch (err) {
      app.log.error({ err, applicationId }, 'suggestions auto-apply failed')
    }
  }

  // Model applications sequentially because each calculation is memory-intensive. A failure still
  // does not prevent the remaining applications from being updated. Stopped between applications
  // once `signal` aborts (leadership lost: the new leader runs the model itself).
  // → the ids of those that failed
  async function updatePredictions (applicationIds, signal) {
    const failedApplicationIds = []
    for (const applicationId of applicationIds) {
      if (signal?.aborted) {
        app.log.info({ applications: applicationIds.length }, 'prediction update stopped')
        return failedApplicationIds
      }
      try {
        await updateAndAutoApplyPredictions(applicationId)
      } catch (err) {
        failedApplicationIds.push(applicationId)
        app.log.error({ err, applicationId }, 'application prediction update failed')
      }
    }

    app.log.info({ applications: applicationIds.length }, 'prediction update complete')
    return failedApplicationIds
  }

  // The model run over an application's history: its suggestions and decompositions saved, its
  // time windows' categories updated. → the categories' thresholds
  async function updateApplicationPredictions (applicationId) {
    const now = Date.now()
    const historyStartTs = getHistoryStartTs(now, clusterTimeZone)

    for (let timeWindowNumber = 1; timeWindowNumber <= timeWindowCountPerDay; timeWindowNumber++) {
      // The last run's decomposition is where this run starts: its applied effects are the gate's
      // starting point (an effect changes only when the new value is more likely right than
      // wrong), and its segment starts let the predictor keep the old baseline segments instead of
      // searching the whole history again.
      const [timeWindowSamples, previousDecomposition] = await Promise.all([
        getAppTimeWindowSamplesByNumber(applicationId, timeWindowNumber, historyStartTs),
        getAppTimeWindowDecomposition(applicationId, timeWindowNumber)
      ])

      if (timeWindowSamples.length === 0) {
        await Promise.all([
          app.saveTimeWindowSuggestions(applicationId, timeWindowNumber, []),
          deleteAppTimeWindowDecomposition(applicationId, timeWindowNumber)
        ])
        continue
      }

      const { suggestions, decomposition } = generateScalingSuggestions({
        timeWindowSamples,
        timeWindowNumber,
        previousDecomposition
      })

      await Promise.all([
        app.saveTimeWindowSuggestions(
          applicationId,
          timeWindowNumber,
          suggestions
        ),
        saveAppTimeWindowDecomposition(applicationId, timeWindowNumber, decomposition)
      ])
    }

    return app.updateCategoryThresholds(applicationId)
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

  function getHistoryStartTs (timestamp, timezone) {
    const historyStart = getClusterDate(timestamp, timezone)
      .startOf('day')
      .minus({ days: TIME_WINDOW_HISTORY_DAYS })
    return Date.UTC(historyStart.year, historyStart.month - 1, historyStart.day)
  }

  async function getAppTimeWindowDecomposition (applicationId, timeWindowNumber) {
    const timeWindowDecompositions = await timeWindowDecompositionEntity.find({
      fields: ['baseline', 'effects', 'modelState'],
      where: {
        applicationId: { eq: applicationId },
        timeWindowNumber: { eq: timeWindowNumber }
      }
    })
    return timeWindowDecompositions[0] ?? null
  }

  // Raw SQL: ON CONFLICT upsert is not expressible through the entity API. The JSONB values are
  // passed as JSON text: the driver would send a nested array as a Postgres array.
  function saveAppTimeWindowDecomposition (applicationId, timeWindowNumber, decomposition) {
    const { baseline, effects, modelState } = decomposition
    return db.query(sql`
      INSERT INTO time_window_decompositions
        (application_id, time_window_number, baseline, effects, model_state, updated_at)
      VALUES (
        ${applicationId}, ${timeWindowNumber}, ${JSON.stringify(baseline)},
        ${JSON.stringify(effects)}, ${JSON.stringify(modelState)},
        now()
      )
      ON CONFLICT (application_id, time_window_number) DO UPDATE SET
        baseline = EXCLUDED.baseline,
        effects = EXCLUDED.effects,
        model_state = EXCLUDED.model_state,
        updated_at = EXCLUDED.updated_at
    `)
  }

  function deleteAppTimeWindowDecomposition (applicationId, timeWindowNumber) {
    return timeWindowDecompositionEntity.delete({
      where: {
        applicationId: { eq: applicationId },
        timeWindowNumber: { eq: timeWindowNumber }
      },
      fields: ['id']
    })
  }

  // A retry runs the model again only for the applications that failed: a run moves an
  // application's saved decompositions on, and auto-applies its suggestions
  function updatePredictionsWithRetry (signal) {
    let pendingApplicationIds = null
    async function updatePendingPredictions () {
      if (pendingApplicationIds === null) {
        const applicationRows = await db.query(
          sql`SELECT DISTINCT application_id AS "applicationId" FROM time_window_stats`
        )
        pendingApplicationIds = applicationRows.map(({ applicationId }) => applicationId)
      }
      pendingApplicationIds = await predictionUpdater.updatePredictions(
        pendingApplicationIds,
        signal
      )
      if (pendingApplicationIds.length > 0) {
        throw new errors.PREDICTIONS_UPDATE_FAILED(pendingApplicationIds.length)
      }
    }

    return retry(updatePendingPredictions, {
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
    if (!isPredictionUpdatesEnabled || closed) return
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

        nextPredictionsUpdateAt = getClusterDate(now, clusterTimeZone)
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
    updateAndAutoApplyPredictions,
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
  app.decorate('updateAndAutoApplyPredictions', predictionUpdater.updateAndAutoApplyPredictions)

  app.addHook('onClose', async () => {
    predictionUpdater.closePredictionUpdates()
  })
}

const plugin = fp(predictionsPlugin, {
  name: 'pattern-predictor',
  dependencies: [
    'env',
    'category-thresholds',
    'suggestions'
  ]
})

module.exports = plugin
module.exports.createPredictionUpdater = createPredictionUpdater
