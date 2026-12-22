'use strict'

const fp = require('fastify-plugin')
const errors = require('../../lib/errors')

// What the planner reads that is not a table as it is: its config (the cluster's timezone and time window, the pods
// thresholds, the hard limits) and the past (per time window, the applied limits with their schedule's source, and
// the pods used).
const MAX_HISTORY_DAYS = 400
const DAY_MS = 24 * 60 * 60 * 1000

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  const { db, sql, entities } = app.platformatic
  const timeWindowMs = app.env.PLT_SCALER_TIME_WINDOW_MINUTES * 60 * 1000

  // Per time window between two instants: the minimum applied then and the schedule that set it
  // (with its source), and the pods used (`pods`, time_window_stats.actual_pods). A window has a
  // row when either side recorded it; the other side's fields are null.
  // Applied windows follow the cluster's local grid, stats windows the UTC one (they differ in half-hour timezones):
  // an applied window takes the stats of the window containing its start; stats containing no applied window
  // start get a row of their own. The minimum is the last set in the window (one row a window); a
  // row ends (`windowEnd`) where the next one starts, or where its window does.
  app.decorate('getPlannerHistory', async (applicationId, from, to) => {
    if (to <= from || to - from > MAX_HISTORY_DAYS * DAY_MS) {
      throw new errors.INVALID_PLANNER_RANGE(MAX_HISTORY_DAYS)
    }
    const historyRows = await db.query(sql`
      WITH limits AS (
        SELECT window_start, min_pods, schedule_id
        FROM applied_limits
        WHERE application_id = ${applicationId} AND window_start >= ${from} AND window_start < ${to}
      ), stats AS (
        SELECT slot_start, slot_end, actual_pods
        FROM time_window_stats
        WHERE application_id = ${applicationId} AND slot_end > ${from} AND slot_start < ${to}
      )
      SELECT
        limits.window_start AS "windowStart",
        limits.min_pods AS "minPods",
        limits.schedule_id AS "scheduleId",
        schedules.source AS "source",
        stats.actual_pods AS "pods",
        NULL::timestamptz AS "statsWindowEnd"
      FROM limits
      LEFT JOIN stats ON stats.slot_start <= limits.window_start AND stats.slot_end > limits.window_start
      LEFT JOIN schedules ON schedules.id = limits.schedule_id
      UNION ALL
      SELECT stats.slot_start, NULL, NULL, NULL, stats.actual_pods, stats.slot_end
      FROM stats
      WHERE stats.slot_start >= ${from} AND NOT EXISTS (
        SELECT 1 FROM limits WHERE limits.window_start >= stats.slot_start AND limits.window_start < stats.slot_end
      )
      ORDER BY 1
    `)
    return historyRows.map((historyRow, index) => {
      const windowEndTs = historyRow.statsWindowEnd?.getTime() ??
        app.getTimeWindowStart(historyRow.windowStart.getTime()) + timeWindowMs
      const nextRowStartTs = historyRows[index + 1]?.windowStart.getTime() ?? Infinity
      return { ...historyRow, windowEnd: new Date(Math.min(windowEndTs, nextRowStartTs)) }
    })
  })

  // The earliest recorded time window (applied limits or stats): the planner's past starts there. Null: nothing yet.
  async function getFirstDataAt (applicationId) {
    const [{ firstDataAt }] = await db.query(sql`
      SELECT LEAST(
        (SELECT min(window_start) FROM applied_limits WHERE application_id = ${applicationId}),
        (SELECT min(slot_start) FROM time_window_stats WHERE application_id = ${applicationId})
      ) AS "firstDataAt"
    `)
    return firstDataAt
  }

  // `thresholds`: a pod count's category is the first threshold it is below; null until the thresholds are worked
  // out.
  app.decorate('getPlannerConfig', async (applicationId) => {
    const [patternConfigs, hardLimits, firstDataAt] = await Promise.all([
      entities.applicationPatternConfig.find({
        fields: ['config'],
        where: { applicationId: { eq: applicationId } },
        limit: 1
      }),
      app.getHardLimits(applicationId),
      getFirstDataAt(applicationId)
    ])
    return {
      timezone: app.env.PLT_SCALER_TIME_SLOT_TIMEZONE,
      windowMinutes: app.env.PLT_SCALER_TIME_WINDOW_MINUTES,
      thresholds: patternConfigs[0]?.config?.categoryThresholds?.values ?? null,
      minPods: hardLimits.minPods,
      maxPods: hardLimits.maxPods,
      firstDataAt
    }
  })
}, {
  name: 'planner',
  dependencies: ['env', 'scale-config', 'plan-enforcer']
})
