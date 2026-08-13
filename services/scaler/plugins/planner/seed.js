'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const { getSlotId } = require('../../lib/ids')
const { getLocalSlotDate } = require('./utils')

const INSERT_BATCH_SIZE = 500

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  const {
    applicationScaleConfig: applicationScaleConfigEntity,
    timeWindowStat: timeWindowStatEntity,
    timeWindowPrediction: timeWindowPredictionEntity
  } = app.platformatic.entities

  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const controlPlaneUrl = app.env.PLT_CONTROL_PLANE_URL.replace(/\/+$/, '')
  const patternPercentile = app.env.PLT_SCALER_PATTERN_PERCENTILE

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

  app.decorate('seedAppTimeWindows', async ({
    applicationName,
    windows: timeWindows,
    replace: shouldReplace = true,
    maxPods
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
    // stat row is written. Its `prediction` is still seeded below — the forecast for a slot exists
    // whether or not the run that would have confirmed it was ever observed.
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
      const localSlotStart = getLocalSlotDate(slotStart.getTime(), clusterTimezone)
      const localSlotEnd = getLocalSlotDate(slotEnd.getTime(), clusterTimezone)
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

    const timeWindowPredictionInputs = []
    for (const timeWindow of timeWindows) {
      if (timeWindow.prediction == null) continue

      const slotStart = new Date(timeWindow.slotStart)
      const slotEnd = new Date(timeWindow.slotEnd)
      const timeWindowPredictionId = getSlotId(
        'pred',
        applicationId,
        slotStart
      )
      timeWindowPredictionInputs.push({
        id: timeWindowPredictionId,
        applicationId,
        slotStart,
        slotEnd,
        slotOfDay: timeWindow.slotOfDay,
        percentile: patternPercentile,
        predictedPods: timeWindow.prediction
      })
    }

    if (shouldReplace) {
      await Promise.all([
        timeWindowStatEntity.delete({
          where: { applicationId: { eq: applicationId } },
          fields: ['id']
        }),
        timeWindowPredictionEntity.delete({
          where: { applicationId: { eq: applicationId } },
          fields: ['id']
        })
      ])
    }

    await insertInputsInBatches(timeWindowStatEntity, timeWindowStatInputs)
    await insertInputsInBatches(
      timeWindowPredictionEntity,
      timeWindowPredictionInputs
    )

    const categoryThresholds =
      await app.updateTimeWindowCategories(applicationId)
    await app.updateApplicationPredictions(applicationId)
    if (maxPods != null && app.updateAppScheduledSlots) {
      await app.updateAppScheduledSlots(applicationId)
    }

    return {
      applicationId,
      maxPods: maxPods ?? undefined,
      inserted: timeWindowStatInputs.length,
      predictionsSeeded: timeWindowPredictionInputs.length,
      thresholds: categoryThresholds
    }
  })
}, {
  name: 'seed',
  dependencies: [
    'env',
    'time-window-categories',
    'pattern-predictor',
    'scale-config'
  ]
})
