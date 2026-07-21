'use strict'

const fp = require('fastify-plugin')

// Planner read model — the queries behind routes/planner.js, one decorator per concern so the
// UI can fetch/preload ranges independently (e.g. pull older history when scrolling back).
// Entity API with explicit bounds and ordering; the range is capped by db.limit.max (5000),
// which comfortably covers the widest real fetch (~7k rows would need 10-minute windows over
// five weeks — see docs/superpowers/plans/2026-07-20-planner-route-client-tz.md).
//
// No percentile filter on predictions: the table only ever holds rows for the configured
// PLT_SCALER_PATTERN_PERCENTILE (the upsert is keyed on app + slot_start), so filtering was
// only ever a way to accidentally get zero rows when the env changed.

const RANGE_LIMIT = 5000 // db.limit.max — the accepted service-wide bound

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  const timezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const defaultWindowMinutes = Number(app.env.PLT_SCALER_TIME_WINDOW_MINUTES)

  // The observed windows the calendar draws in the past.
  app.decorate('getPlannerHistory', (applicationId, from, to) =>
    app.platformatic.entities.timeWindowStat.find({
      fields: ['id', 'slotStart', 'pods', 'actualPods', 'category'],
      where: {
        applicationId: { eq: applicationId },
        slotStart: { gte: from, lte: to }
      },
      orderBy: [{ field: 'slotStart', direction: 'asc' }],
      limit: RANGE_LIMIT
    }))

  // The forecast windows (the configured percentile's rows — the only ones that exist).
  app.decorate('getPlannerPredictions', (applicationId, from, to) =>
    app.platformatic.entities.timeWindowPrediction.find({
      fields: ['id', 'slotStart', 'predictedPods', 'category'],
      where: {
        applicationId: { eq: applicationId },
        slotStart: { gte: from, lte: to }
      },
      orderBy: [{ field: 'slotStart', direction: 'asc' }],
      limit: RANGE_LIMIT
    }))

  // The planner's static context: the cluster timezone the analysis is anchored to, the window
  // size, and the category legend. Replaces the frontend's raw applicationPatternConfigs fetch.
  app.decorate('getPlannerConfig', async (applicationId) => {
    const configRows = await app.platformatic.entities.applicationPatternConfig.find({
      where: { applicationId: { eq: applicationId } },
      limit: 1
    })
    const config = configRows[0]?.config ?? null
    return {
      clusterTimezone: timezone,
      windowMinutes: Number(config?.timeWindowMinutes ?? defaultWindowMinutes),
      categories: config?.categoryThresholds ?? null
    }
  })
}, { name: 'planner', dependencies: ['env'] })
