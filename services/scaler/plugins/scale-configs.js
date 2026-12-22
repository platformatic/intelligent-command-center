'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')

module.exports = fp(async function (app) {
  const defaultMinPods = app.env.PLT_SCALER_MIN_PODS_DEFAULT
  const defaultMaxPods = app.env.PLT_SCALER_MAX_PODS_DEFAULT

  app.decorate('getScaleConfig', async (applicationId, tx) => {
    const scaleConfigs = await app.platformatic.entities.applicationScaleConfig.find({
      where: { applicationId: { eq: applicationId } },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 1,
      tx
    })
    return scaleConfigs.length > 0 ? scaleConfigs[0] : null
  })

  // The limits of an application without a scale config
  app.decorate('getDefaultHardLimits', () => {
    return { minPods: defaultMinPods, maxPods: defaultMaxPods }
  })

  // The application's own limits: its scale config's, or the defaults without one
  app.decorate('getHardLimits', async (applicationId) => {
    const scaleConfig = await app.getScaleConfig(applicationId)
    return {
      minPods: scaleConfig?.minPods ?? defaultMinPods,
      maxPods: scaleConfig?.maxPods ?? defaultMaxPods
    }
  })

  function clamp (value, lo, hi) {
    if (lo != null && value < lo) value = lo
    if (hi != null && value > hi) value = hi
    return value
  }

  app.decorate('getScalingLimits', async (applicationId) => {
    const [hard, soft] = await Promise.all([
      app.getScaleConfig(applicationId),
      app.store.getSoftLimits(applicationId)
    ])

    if (hard === null && soft === null) return null

    const hardMin = hard?.minPods ?? null
    const hardMax = hard?.maxPods ?? null

    let minPods = hardMin
    let maxPods = hardMax

    if (soft) {
      if (soft.min != null) {
        minPods = clamp(soft.min, hardMin, hardMax)
      }
      if (soft.max != null) {
        maxPods = clamp(soft.max, hardMin, hardMax)
      }
    }

    if (minPods != null && maxPods != null && minPods > maxPods) {
      minPods = maxPods
    }
    return { minPods, maxPods }
  })

  // Bring a controller into a pod window NOW, and push the window into the live signal scaler so its
  // in-memory config is not stale.
  //
  // Limits are otherwise only a CLAMP applied when an algorithm happens to make a decision — v2 only
  // decides when pods stream signals, so an idle application would sit below a new floor indefinitely.
  // A schedule has to be able to raise the floor with no traffic at all, so it actuates here.
  async function applyPodWindow (applicationId, controller, { minPods, maxPods }) {
    const replicas = controller.replicas
    // Live scaling off: nothing follows the load, so the pods are kept at the minimum (a schedule's that ends
    // brings them down to the next one)
    const applicationSettings = await app.getApplicationSettings(applicationId)
    const isLiveScalingOff = applicationSettings.live.enabled === false
    const isAboveKeptMin = isLiveScalingOff && minPods != null && replicas > minPods
    if (minPods != null && (replicas < minPods || isAboveKeptMin)) {
      await app.updateControllerReplicas(applicationId, minPods)
    } else if (maxPods != null && replicas > maxPods) {
      await app.updateControllerReplicas(applicationId, maxPods)
    }

    if (app.signalScalerExecutor) {
      await app.signalScalerExecutor.updateApplicationConfig(applicationId, {
        pods: { min: minPods, max: maxPods }
      })
    }
  }

  // Re-apply the EFFECTIVE window (hard ∩ soft). The plan enforcer calls this when the minimum
  // it enforces changes — that is what makes a schedule actually scale the application.
  //
  // Unlike saveScaleConfig this must never throw: the tick sweeps every application with a schedule or
  // a scale config, and one that is not deployed yet simply has no controller to move. With no
  // limits at all: the defaults (as getHardLimits), so with live scaling off a schedule's that
  // ends brings the pods down to them (v1's algorithm still reads no limits as none)
  app.decorate('enforceScalingLimits', async (applicationId) => {
    const [scalingLimits, controller] = await Promise.all([
      app.getScalingLimits(applicationId),
      app.getApplicationController(applicationId)
    ])
    if (controller === null) return
    await applyPodWindow(applicationId, controller, scalingLimits ?? app.getDefaultHardLimits())
  })

  app.decorate('saveScaleConfig', async (applicationId, config) => {
    const controller = await app.getApplicationController(applicationId)
    /* c8 ignore next 3 */
    if (controller === null) {
      throw new errors.APPLICATION_CONTROLLER_NOT_FOUND(applicationId)
    }

    const scaleConfigInput = {
      applicationId,
      minPods: config.minPods,
      maxPods: config.maxPods
    }
    const savedScaleConfig = await app.platformatic.entities.applicationScaleConfig.save({
      input: scaleConfigInput
    })
    // Saved first, then the window in force pushed (the new limits with a running schedule's minimum
    // in them): never the bare limits, under which the scaler could drop a schedule's pods for a moment
    const scalingLimits = await app.getScalingLimits(applicationId)
    await applyPodWindow(applicationId, controller, scalingLimits)

    // the plan does not change, only its clamp; never rejects
    app.enforceCurrentApplicationPlan?.(applicationId)
    return savedScaleConfig
  })

  app.decorate('saveDefaultScaleConfig', async (applicationId) => {
    const scaleConfig = await app.getScaleConfig(applicationId)
    /* c8 ignore next */
    if (scaleConfig !== null) return

    const scaleConfigInput = {
      applicationId,
      minPods: defaultMinPods,
      maxPods: defaultMaxPods
    }

    await app.platformatic.entities.applicationScaleConfig.save({
      input: scaleConfigInput
    })
    // the plan does not change, only its clamp; never rejects
    app.enforceCurrentApplicationPlan?.(applicationId)
  })
}, {
  name: 'scale-config',
  dependencies: ['env', 'store', 'application-settings']
})
