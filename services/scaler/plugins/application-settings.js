'use strict'

const { isDeepStrictEqual } = require('node:util')
const fp = require('fastify-plugin')
const errors = require('../lib/errors')
const { acquireTransactionLock } = require('./planner/utils')

const SCHEDULE_FIELD_KEYS = ['pods', 'hours', 'repeat', 'name', 'tags']

// An application's settings have two parts, each stored in its own column: `live` (how the live algorithm scales it)
// and `planner` (how its planner shows it). Only the settings an application changed are stored (its overrides); a
// setting set back to its default is removed, so the application follows the default again when it changes.
module.exports = fp(async function (app) {
  const defaultApplicationSettings = {
    live: {
      enabled: true,
      maxScaleUpStep: Number(app.env.PLT_SIGNALS_SCALER_MAX_SCALE_UP_STEP),
      scaleUpAfterScaleUpMs: Number(app.env.PLT_SIGNALS_SCALER_COOLDOWN_SCALE_UP_AFTER_SCALE_UP_MS),
      scaleUpAfterScaleDownMs: Number(app.env.PLT_SIGNALS_SCALER_COOLDOWN_SCALE_UP_AFTER_SCALE_DOWN_MS),
      scaleDownAfterScaleUpMs: Number(app.env.PLT_SIGNALS_SCALER_COOLDOWN_SCALE_DOWN_AFTER_SCALE_UP_MS),
      scaleDownAfterScaleDownMs: Number(app.env.PLT_SIGNALS_SCALER_COOLDOWN_SCALE_DOWN_AFTER_SCALE_DOWN_MS)
    },
    planner: {
      // Deviations below it are neither listed nor auto-applied; every day's always are
      suggestionMinConfidence: app.env.PLT_SCALER_SUGGESTION_MIN_CONFIDENCE,
      // The suggestions at the minimum confidence applied as schedules after each model run
      autoApplySuggestions: app.env.PLT_SCALER_AUTO_APPLY_SUGGESTIONS,
      // The fields on each schedule in the planner's calendar, top to bottom; the first displayed one is its title
      scheduleFields: [
        { key: 'pods', isDisplayed: true },
        { key: 'hours', isDisplayed: true },
        { key: 'repeat', isDisplayed: false },
        { key: 'name', isDisplayed: false },
        { key: 'tags', isDisplayed: true }
      ]
    }
  }
  app.decorate('defaultApplicationSettings', defaultApplicationSettings)

  // Scaling down sooner than the load has spread over the new pods would remove pods it still needs
  const minScaleDownAfterScaleUpMs = Math.max(
    Number(app.env.PLT_SIGNALS_SCALER_ELU_REDISTRIBUTION_MS),
    Number(app.env.PLT_SIGNALS_SCALER_HEAP_REDISTRIBUTION_MS)
  )
  app.decorate('minScaleDownAfterScaleUpMs', minScaleDownAfterScaleUpMs)

  function validateApplicationSettingChanges ({ live, planner }) {
    const scaleDownAfterScaleUpMs = live?.scaleDownAfterScaleUpMs
    if (scaleDownAfterScaleUpMs !== undefined && scaleDownAfterScaleUpMs < minScaleDownAfterScaleUpMs) {
      throw new errors.INVALID_APPLICATION_SETTING(
        `live.scaleDownAfterScaleUpMs must be at least ${minScaleDownAfterScaleUpMs}; got ${scaleDownAfterScaleUpMs}`
      )
    }

    const scheduleFields = planner?.scheduleFields
    if (scheduleFields === undefined) return
    const scheduleFieldKeys = scheduleFields.map(({ key }) => key)
    const hasEveryFieldOnce = scheduleFieldKeys.length === SCHEDULE_FIELD_KEYS.length &&
      SCHEDULE_FIELD_KEYS.every((fieldKey) => scheduleFieldKeys.includes(fieldKey))
    const hasDisplayedField = scheduleFields.some(({ isDisplayed }) => isDisplayed)
    if (!hasEveryFieldOnce || !hasDisplayedField) {
      throw new errors.INVALID_APPLICATION_SETTING(
        `planner.scheduleFields must list ${SCHEDULE_FIELD_KEYS.join(', ')} once each, at least one displayed`
      )
    }
  }

  function removeDefaultSettings (settingOverrides, defaultSettings) {
    const changedSettingEntries = Object.entries(settingOverrides).filter(([settingName, settingValue]) => {
      return !isDeepStrictEqual(settingValue, defaultSettings[settingName])
    })
    return Object.fromEntries(changedSettingEntries)
  }

  async function getApplicationSettingOverrides (applicationId, tx) {
    const [applicationSettingsRow] = await app.platformatic.entities.applicationSetting.find({
      where: { applicationId: { eq: applicationId } },
      fields: ['liveSettings', 'plannerSettings'],
      limit: 1,
      tx
    })
    return {
      live: applicationSettingsRow?.liveSettings ?? {},
      planner: applicationSettingsRow?.plannerSettings ?? {}
    }
  }

  function buildApplicationSettings (applicationSettingOverrides) {
    return {
      live: { ...defaultApplicationSettings.live, ...applicationSettingOverrides.live },
      planner: { ...defaultApplicationSettings.planner, ...applicationSettingOverrides.planner }
    }
  }

  app.decorate('getApplicationSettings', async (applicationId, tx) => {
    const applicationSettingOverrides = await getApplicationSettingOverrides(applicationId, tx)
    return buildApplicationSettings(applicationSettingOverrides)
  })

  // `applicationSettingChanges`: { live?, planner? }, each with only its changed settings
  app.decorate('updateApplicationSettings', async (applicationId, applicationSettingChanges) => {
    validateApplicationSettingChanges(applicationSettingChanges)

    const { db, sql } = app.platformatic
    // Read, merged and written under a lock: a save at the same time does not lose these changes
    const {
      savedSettingOverrides,
      liveSettingOverrides,
      plannerSettingOverrides
    } = await db.tx(async (tx) => {
      await acquireTransactionLock(`application-settings:${applicationId}`, tx, sql)
      const savedSettingOverrides = await getApplicationSettingOverrides(applicationId, tx)

      const liveSettingOverrides = removeDefaultSettings(
        { ...savedSettingOverrides.live, ...applicationSettingChanges.live },
        defaultApplicationSettings.live
      )
      const plannerSettingOverrides = removeDefaultSettings(
        { ...savedSettingOverrides.planner, ...applicationSettingChanges.planner },
        defaultApplicationSettings.planner
      )

      const liveSettingsJson = JSON.stringify(liveSettingOverrides)
      const plannerSettingsJson = JSON.stringify(plannerSettingOverrides)
      await tx.query(sql`
        INSERT INTO application_settings (application_id, live_settings, planner_settings)
        VALUES (${applicationId}, ${liveSettingsJson}::jsonb, ${plannerSettingsJson}::jsonb)
        ON CONFLICT (application_id) DO UPDATE SET
          live_settings = EXCLUDED.live_settings,
          planner_settings = EXCLUDED.planner_settings
      `)
      return { savedSettingOverrides, liveSettingOverrides, plannerSettingOverrides }
    })
    const applicationSettings = buildApplicationSettings({
      live: liveSettingOverrides,
      planner: plannerSettingOverrides
    })

    // The minimum confidence, or auto-apply, changed: applied now, not at the next model run. On
    // the leader before answering, so the planner read again after the save shows it; on another
    // instance only handed to the leader (a later read shows it). Best effort: a failure is logged.
    const previousApplicationSettings = buildApplicationSettings(savedSettingOverrides)
    const previousPlannerSettings = previousApplicationSettings.planner
    const plannerSettings = applicationSettings.planner
    const areAutoApplySettingsChanged = (
      plannerSettings.autoApplySuggestions !== previousPlannerSettings.autoApplySuggestions ||
      plannerSettings.suggestionMinConfidence !== previousPlannerSettings.suggestionMinConfidence
    )
    if (areAutoApplySettingsChanged && app.autoApplySuggestions) {
      await app.autoApplySuggestions(applicationId)
        .catch((err) => app.log.error({ err, applicationId }, 'suggestions auto-apply failed'))
    }

    // Live scaling turned off: the pods brought to the minimum now, not at the next change (in the background)
    const previousLiveSettings = previousApplicationSettings.live
    const isLiveScalingTurnedOff = applicationSettings.live.enabled === false && previousLiveSettings.enabled !== false
    if (isLiveScalingTurnedOff && app.enforceScalingLimits) {
      app.enforceScalingLimits(applicationId)
        .catch((err) => app.log.error({ err, applicationId }, 'pods not brought to the minimum'))
    }
    return applicationSettings
  })
}, {
  name: 'application-settings',
  dependencies: ['env']
})
