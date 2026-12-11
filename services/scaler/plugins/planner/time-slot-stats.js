'use strict'

const fp = require('fastify-plugin')
const { IANAZone } = require('luxon')
const { getLocalTimeSlotOfDay, getLocalSlotDate } = require('./utils')
const { getSlotId } = require('../../lib/ids')
const { getMaxMetricSamples } = require('../../lib/time-slot-metrics')
const errors = require('../../lib/errors')

const MS_PER_DAY = 24 * 60 * 60 * 1000
const METRIC_NAMES = ['elu', 'heap', 'rps']
const PERCENTILE_NAMES = ['min', 'max', 'p50', 'p75', 'p90', 'p95', 'p99']

function validateWindowMinutes (timeWindowMinutes, timeSlotMinutes) {
  const isValid = Number.isInteger(timeWindowMinutes) &&
    timeWindowMinutes > timeSlotMinutes &&
    timeWindowMinutes % timeSlotMinutes === 0 &&
    1440 % timeWindowMinutes === 0

  if (!isValid) {
    throw new errors.INVALID_TIME_WINDOW(timeWindowMinutes)
  }
}

function validateTimezone (clusterTimezone) {
  if (!IANAZone.isValidZone(clusterTimezone)) {
    throw new errors.INVALID_TIME_SLOT_TIMEZONE(clusterTimezone)
  }
}

function capitalize (text) {
  return text[0].toUpperCase() + text.slice(1)
}

function getTimeSlotOfDay (timeSlotStart, timeSlotDurationMs) {
  const timeIntoDay = ((timeSlotStart % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY
  return Math.floor(timeIntoDay / timeSlotDurationMs) + 1
}

module.exports = fp(async function (app) {
  // The percentile math ships only in the commercial build (lib/pattern-predictor/ is deleted
  // by the OSS filter). Unlike the sibling planner plugins this one is not gated on the
  // algorithm version — its tests run under v1 — so on OSS it skips instead of throwing:
  // nothing feeds it there anyway (only the v2 signal scaler calls recordTimeSlotStats).
  let calculateTimeWeightedPercentiles
  try {
    ;({ calculateTimeWeightedPercentiles } = require('../../lib/pattern-predictor/time-weighted-percentiles'))
  } catch {
    app.log.info('[time-slot-stats] Skipped - the pattern scaling library is not available in the OSS version of ICC')
    return
  }

  const timeSlotMinutes = app.env.PLT_SCALER_TIME_SLOT_MINUTES
  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  validateTimezone(clusterTimezone)

  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  validateWindowMinutes(timeWindowMinutes, timeSlotMinutes)

  const patternPercentile = app.env.PLT_SCALER_PATTERN_PERCENTILE
  const metricPercentiles = {
    elu: app.env.PLT_SCALER_ELU_PERCENTILE,
    heap: app.env.PLT_SCALER_HEAP_PERCENTILE,
    rps: app.env.PLT_SCALER_RPS_PERCENTILE
  }

  const timeSlotDurationMs = timeSlotMinutes * 60 * 1000
  const timeWindowDurationMs = timeWindowMinutes * 60 * 1000

  app.decorate('saveTimeSlotStats', async (applicationId) => {
    const timeSlotBucket = await app.getTimeSlotBucket(applicationId)
    const timeSlotStart = timeSlotBucket.slotStart
    const timeSlotEnd = timeSlotStart + timeSlotDurationMs
    // Two independent series over the same targets: the unclamped desired count and the actual
    // running pod count. Weighted separately, both stored (actual_* mirrors the unclamped columns).
    const timeSlotUnclampedStats = calculateTimeWeightedPercentiles(
      timeSlotBucket.targets,
      timeSlotStart,
      timeSlotEnd,
      'unclamped'
    )
    const timeSlotActualStats = calculateTimeWeightedPercentiles(
      timeSlotBucket.targets,
      timeSlotStart,
      timeSlotEnd,
      'actual'
    )
    if (!timeSlotUnclampedStats || !timeSlotActualStats) return

    const timeSlotStatId = getSlotId('slot', applicationId, timeSlotStart)
    const timeSlotStartDate = new Date(timeSlotStart)
    const timeSlotEndDate = new Date(timeSlotEnd)

    const slotOfDay = getTimeSlotOfDay(timeSlotStart, timeSlotDurationMs)
    const localSlotOfDay = getLocalTimeSlotOfDay(
      timeSlotStart,
      timeSlotDurationMs,
      clusterTimezone
    )

    await app.platformatic.entities.timeSlotStat.save({
      input: {
        // The deterministic id makes Platformatic save retries update the existing row.
        id: timeSlotStatId,
        applicationId,
        slotStart: timeSlotStartDate,
        slotEnd: timeSlotEndDate,
        slotOfDay,
        localSlotOfDay,
        minPods: timeSlotUnclampedStats.min,
        maxPods: timeSlotUnclampedStats.max,
        p50Pods: timeSlotUnclampedStats.p50,
        p75Pods: timeSlotUnclampedStats.p75,
        p90Pods: timeSlotUnclampedStats.p90,
        p95Pods: timeSlotUnclampedStats.p95,
        p99Pods: timeSlotUnclampedStats.p99,
        actualMinPods: timeSlotActualStats.min,
        actualMaxPods: timeSlotActualStats.max,
        actualP50Pods: timeSlotActualStats.p50,
        actualP75Pods: timeSlotActualStats.p75,
        actualP90Pods: timeSlotActualStats.p90,
        actualP95Pods: timeSlotActualStats.p95,
        actualP99Pods: timeSlotActualStats.p99
      }
    })

    try {
      await saveTimeSlotMetricStats(applicationId, timeSlotBucket, slotOfDay, localSlotOfDay)
    } catch (err) {
      app.log.error({ err, applicationId }, '[time-slot-stats] failed to save the metric stats')
    }

    return timeSlotBucket
  })

  // The max ELU and heap across the application's services, and its requests per second: every percentile
  // over the slot, as columns `elu_p90`, `heap_max`, `rps_p50`, … NULL for a metric without values;
  // no row without any.
  async function saveTimeSlotMetricStats (
    applicationId,
    timeSlotBucket,
    slotOfDay,
    localSlotOfDay
  ) {
    const timeSlotStart = timeSlotBucket.slotStart
    const timeSlotEnd = timeSlotStart + timeSlotDurationMs

    const columns = {}
    let hasValues = false
    for (const metricName of METRIC_NAMES) {
      // The requests per second are the application's, on each entry; the ELU and the heap the max across its services
      let samples
      if (metricName === 'rps') {
        samples = timeSlotBucket.targets.map(
          ({ timestamp, rps }) => ({ timestamp, value: rps })
        )
      } else {
        samples = getMaxMetricSamples(timeSlotBucket.targets, metricName)
      }
      const stats = calculateTimeWeightedPercentiles(samples, timeSlotStart, timeSlotEnd)
      if (stats) hasValues = true
      for (const percentile of PERCENTILE_NAMES) {
        columns[metricName + capitalize(percentile)] = stats?.[percentile] ?? null
      }
    }
    if (!hasValues) return

    await app.platformatic.entities.timeSlotMetricStat.save({
      input: {
        id: getSlotId('mslot', applicationId, timeSlotStart),
        applicationId,
        slotStart: new Date(timeSlotStart),
        slotEnd: new Date(timeSlotEnd),
        slotOfDay,
        localSlotOfDay,
        ...columns
      }
    })
  }

  // The window's value of each metric: its configured percentile averaged over the window's slots
  // that have it. No row when no slot has a value.
  async function saveTimeWindowMetricStats (applicationId, timeWindowStart) {
    const timeWindowEnd = timeWindowStart + timeWindowDurationMs
    const timeSlotsStats = await app.platformatic.entities.timeSlotMetricStat.find({
      where: {
        applicationId: { eq: applicationId },
        slotStart: { gte: new Date(timeWindowStart), lt: new Date(timeWindowEnd) }
      }
    })

    const values = {}
    for (const metricName of METRIC_NAMES) {
      const field = metricName + capitalize(metricPercentiles[metricName])
      const slotValues = timeSlotsStats
        .map((timeSlotStats) => timeSlotStats[field])
        .filter((value) => value !== null && value !== undefined)
      values[metricName] = slotValues.length
        ? slotValues.reduce((sum, value) => sum + value, 0) / slotValues.length
        : null
    }
    if (METRIC_NAMES.every((metricName) => values[metricName] === null)) return

    await app.platformatic.entities.timeWindowMetricStat.save({
      input: {
        id: getSlotId('mstats', applicationId, timeWindowStart),
        applicationId,
        slotStart: new Date(timeWindowStart),
        slotEnd: new Date(timeWindowEnd),
        slotOfDay: getTimeSlotOfDay(timeWindowStart, timeWindowDurationMs),
        localSlotOfDay: getLocalTimeSlotOfDay(
          timeWindowStart,
          timeWindowDurationMs,
          clusterTimezone
        ),
        localSlotStart: getLocalSlotDate(timeWindowStart, clusterTimezone),
        localSlotEnd: getLocalSlotDate(timeWindowEnd, clusterTimezone),
        ...values
      }
    })
  }

  async function saveTimeWindowStats (applicationId, timeWindowStart) {
    const timeWindowEnd = timeWindowStart + timeWindowDurationMs

    const timeWindowStartDate = new Date(timeWindowStart)
    const timeWindowEndDate = new Date(timeWindowEnd)

    const timeSlotsStats = await app.platformatic.entities.timeSlotStat.find({
      where: {
        applicationId: { eq: applicationId },
        slotStart: { gte: timeWindowStartDate, lt: timeWindowEndDate }
      }
    })
    if (timeSlotsStats.length === 0) return null

    // time_window_stats keeps only the configured percentile used for scaling calculations
    // (min → minPods, p90 → p90Pods, …). time_slot_stats still keeps all percentiles.
    const timeWindowUnclampedPodsField = patternPercentile + 'Pods'
    const capitalizedPatternPercentile = patternPercentile[0].toUpperCase() + patternPercentile.slice(1)
    const timeWindowActualPodsField = 'actual' + capitalizedPatternPercentile + 'Pods'

    let timeWindowUnclampedPodsTotal = 0
    let timeWindowActualPodsTotal = 0
    for (const timeSlotStats of timeSlotsStats) {
      timeWindowUnclampedPodsTotal += timeSlotStats[timeWindowUnclampedPodsField]
      timeWindowActualPodsTotal += timeSlotStats[timeWindowActualPodsField]
    }
    const timeWindowUnclampedPods = Math.round(
      timeWindowUnclampedPodsTotal / timeSlotsStats.length
    )
    const timeWindowActualPods = Math.round(
      timeWindowActualPodsTotal / timeSlotsStats.length
    )

    const timeWindowStatId = getSlotId('stats', applicationId, timeWindowStart)
    const slotOfDay = getTimeSlotOfDay(timeWindowStart, timeWindowDurationMs)
    const localSlotOfDay = getLocalTimeSlotOfDay(
      timeWindowStart,
      timeWindowDurationMs,
      clusterTimezone
    )
    const localSlotStart = getLocalSlotDate(timeWindowStart, clusterTimezone)
    const localSlotEnd = getLocalSlotDate(timeWindowEnd, clusterTimezone)

    const timeWindowStats = await app.platformatic.entities.timeWindowStat.save({
      input: {
        // Derived from (application_id, slot_start) — see lib/ids.js. The DB has no id default.
        id: timeWindowStatId,
        applicationId,
        slotStart: timeWindowStartDate,
        slotEnd: timeWindowEndDate,
        slotOfDay,
        localSlotOfDay,
        localSlotStart,
        localSlotEnd,
        pods: timeWindowUnclampedPods,
        actualPods: timeWindowActualPods
      }
    })

    return timeWindowStats
  }

  async function recordTimeSlotStats ({ applicationId, podCounts, metrics, rps, timestamp }) {
    const isTimeSlotBucketClosed = await app.isTimeSlotBucketClosed(
      applicationId,
      timestamp
    )

    let closedTimeSlotBucket = null
    if (isTimeSlotBucketClosed) {
      closedTimeSlotBucket = await app.saveTimeSlotStats(applicationId)
    }

    await app.updateTimeSlotBucket({
      applicationId,
      podCounts,
      metrics,
      rps,
      timestamp
    })

    if (!closedTimeSlotBucket) return

    const closedTimeSlotEnd = closedTimeSlotBucket.slotStart + timeSlotDurationMs
    const isTimeWindowClosed = closedTimeSlotEnd % timeWindowDurationMs === 0
    if (!isTimeWindowClosed) return

    const timeWindowStart = closedTimeSlotEnd - timeWindowDurationMs
    try {
      await saveTimeWindowMetricStats(applicationId, timeWindowStart)
    } catch (err) {
      app.log.error(
        { err, applicationId },
        '[time-slot-stats] failed to save the window metric stats'
      )
    }

    const timeWindowStats = await saveTimeWindowStats(applicationId, timeWindowStart)
    if (!timeWindowStats) return

    try {
      await app.updateTimeWindowCategories(applicationId)
    } catch (err) {
      app.log.error({ err, applicationId }, '[time-slot-stats] failed to categorize windows')
    }
  }

  // Serialize per application so concurrent controllers can't race the read-close-reset.
  const promisesByAppId = new Map()

  app.decorate('recordTimeSlotStats', (timeSlotStats) => {
    const { applicationId } = timeSlotStats
    const previousRecordingPromise = promisesByAppId.get(applicationId) ?? Promise.resolve()
    const recordingPromise = previousRecordingPromise
      .then(() => recordTimeSlotStats(timeSlotStats))
      .catch((err) => app.log.error(
        { err, applicationId },
        '[time-slot-stats] recordTimeSlotStats failed'
      ))

    promisesByAppId.set(applicationId, recordingPromise)

    recordingPromise.finally(() => {
      if (promisesByAppId.get(applicationId) === recordingPromise) {
        promisesByAppId.delete(applicationId)
      }
    })

    return recordingPromise
  })
}, {
  name: 'time-slot-stats',
  dependencies: ['env', 'time-slot-bucket', 'time-window-categories']
})
