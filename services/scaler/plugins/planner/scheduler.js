'use strict'

const fp = require('fastify-plugin')
const { setTimeout: sleep } = require('node:timers/promises')
const { getSlotId } = require('../../lib/ids')
const { iterateScheduleSlotCandidates } = require('../../lib/scheduler/schedule-occurrences')
const { composeScheduleSlots } = require('../../lib/scheduler/schedule-composer')
const { getClusterDate, getLocalTimeSlotOfDay } = require('./utils')
const { retry } = require('../utils')
const errors = require('../../lib/errors')

const MINUTES_PER_DAY = 24 * 60
const UPDATE_RETRIES = 5
const UPDATE_MIN_TIMEOUT = 1_000
const UPDATE_MAX_TIMEOUT = 30_000

function createScheduler (app) {
  const enabled = app.env.PLT_SCALER_SCHEDULER_ENABLED
  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const tickMinutes = app.env.PLT_SCALER_SCHEDULER_TICK_MINUTES
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const predictionHorizonDays = app.env.PLT_SCALER_PATTERN_PREDICTION_DAYS

  const validTickMinutes = Number.isInteger(tickMinutes) &&
    tickMinutes >= 1 &&
    tickMinutes <= 60 &&
    60 % tickMinutes === 0

  if (!validTickMinutes) {
    throw new errors.SCHEDULE_INVALID_TICK_INTERVAL(tickMinutes)
  }

  const { sql, db, entities } = app.platformatic
  const scheduleEntity = entities.schedule
  const scheduledSlotEntity = entities.scheduledSlot
  const timeWindowDurationMs = timeWindowMinutes * 60 * 1000
  const timeWindowCountPerDay = MINUTES_PER_DAY / timeWindowMinutes
  const schedulerIntervalSeconds = tickMinutes * 60
  const schedulerIntervalMs = schedulerIntervalSeconds * 1000
  const softLimitTtlBufferSeconds = 5 * 60
  const softLimitTtlSeconds = schedulerIntervalSeconds + softLimitTtlBufferSeconds

  let controller = null
  let closed = false

  const updatesByApplicationId = new Map()

  function clampMinPods (minPods, hardMinPods, hardMaxPods) {
    if (hardMinPods != null && minPods < hardMinPods) return hardMinPods
    if (hardMaxPods != null && minPods > hardMaxPods) return hardMaxPods
    return minPods
  }

  function buildScheduledSlots (
    schedules,
    scaleConfig,
    horizonStartTs,
    horizonEndTs,
    timeWindowNumber
  ) {
    const slotCandidates = []
    for (const schedule of schedules) {
      const scheduleSlotCandidates = iterateScheduleSlotCandidates(
        schedule,
        horizonStartTs,
        horizonEndTs,
        timeWindowMinutes
      )
      for (const slotCandidate of scheduleSlotCandidates) {
        const slotTimeWindowNumber = getLocalTimeSlotOfDay(
          slotCandidate.slotStart,
          timeWindowDurationMs,
          clusterTimezone
        )
        if (slotTimeWindowNumber === timeWindowNumber) {
          slotCandidates.push(slotCandidate)
        }
      }
    }

    return composeScheduleSlots(slotCandidates, {
      minPods: scaleConfig?.minPods ?? null,
      maxPods: scaleConfig?.maxPods ?? null
    })
  }

  function getActiveAppSchedules (applicationId, now) {
    const nowDate = new Date(now)
    return scheduleEntity.find({
      where: {
        applicationId: { eq: applicationId },
        isActive: { eq: true },
        or: [
          { expiresAt: { eq: null } },
          { expiresAt: { gt: nowDate } }
        ]
      },
      orderBy: [{ field: 'id', direction: 'asc' }],
      paginate: false
    })
  }

  async function getScheduleApplicationIds () {
    const applicationRows = await db.query(sql`
      SELECT DISTINCT application_id AS "applicationId"
      FROM schedules
    `)
    return applicationRows.map((application) => application.applicationId)
  }

  async function updateAppScheduledSlotsOnce (applicationId) {
    const now = Date.now()
    const horizonStart = getClusterDate(now, clusterTimezone).startOf('day')
    const horizonStartTs = horizonStart.toMillis()
    const horizonEndTs = horizonStart
      .plus({ days: predictionHorizonDays })
      .toMillis()

    const [schedules, scaleConfig] = await Promise.all([
      getActiveAppSchedules(applicationId, now),
      app.getScaleConfig(applicationId)
    ])

    for (let timeWindowNumber = 1; timeWindowNumber <= timeWindowCountPerDay; timeWindowNumber++) {
      const scheduledSlots = buildScheduledSlots(
        schedules,
        scaleConfig,
        horizonStartTs,
        horizonEndTs,
        timeWindowNumber
      )

      const scheduledSlotInputs = scheduledSlots.map((scheduledSlot) => {
        return {
          id: getSlotId('sched', applicationId, scheduledSlot.slotStart),
          applicationId,
          scheduleId: scheduledSlot.scheduleId,
          slotStart: new Date(scheduledSlot.slotStart),
          slotEnd: new Date(scheduledSlot.slotEnd),
          timeWindowNumber,
          minPods: scheduledSlot.minPods,
          unclampedMinPods: scheduledSlot.unclampedMinPods
        }
      })

      await db.tx(async (tx) => {
        await scheduledSlotEntity.delete({
          where: {
            applicationId: { eq: applicationId },
            timeWindowNumber: { eq: timeWindowNumber }
          },
          fields: ['id'],
          tx
        })
        if (scheduledSlotInputs.length > 0) {
          await scheduledSlotEntity.insert({
            inputs: scheduledSlotInputs, tx
          })
        }
      })
    }
  }

  async function updateAppScheduledSlotsDedup (applicationId, updateState) {
    let updateError = null
    do {
      updateState.isPending = false
      try {
        await updateAppScheduledSlotsOnce(applicationId)
        updateError = null
      } catch (err) {
        updateError = err
      }
    } while (updateState.isPending)

    if (updateError) throw updateError
  }

  function updateAppScheduledSlots (applicationId) {
    const updateState = updatesByApplicationId.get(applicationId)
    if (updateState) {
      updateState.isPending = true
      return updateState.promise
    }

    const newUpdateState = { promise: null, isPending: false }
    const updatePromise = Promise.resolve()
      .then(() => updateAppScheduledSlotsDedup(
        applicationId,
        newUpdateState
      ))

    newUpdateState.promise = updatePromise
    updatesByApplicationId.set(applicationId, newUpdateState)

    const clearUpdatePromise = () => {
      updatesByApplicationId.delete(applicationId)
    }

    updatePromise.then(clearUpdatePromise, clearUpdatePromise)
    return updatePromise
  }

  async function updateAllAppScheduledSlots () {
    const applicationIds = await getScheduleApplicationIds()
    let failedApplicationsCount = 0

    for (const applicationId of applicationIds) {
      try {
        await updateAppScheduledSlots(applicationId)
      } catch (err) {
        failedApplicationsCount++
        app.log.error({ err, applicationId }, 'scheduled slots update failed')
      }
    }

    if (failedApplicationsCount > 0) {
      throw new Error(
        `Scheduled slots update failed for ${failedApplicationsCount} application(s)`
      )
    }
  }

  async function applyAppScheduledLimits (applicationId, now) {
    const scheduledSlots = await scheduledSlotEntity.find({
      fields: ['minPods', 'scheduleId'],
      where: {
        applicationId: { eq: applicationId },
        slotStart: { lte: new Date(now) },
        slotEnd: { gt: new Date(now) }
      },
      limit: 1
    })

    const scheduledSlot = scheduledSlots[0]
    if (!scheduledSlot) {
      await app.store.clearSoftLimits(applicationId)
      await app.enforceScalingLimits(applicationId)
      return
    }

    const hardLimits = await app.getScaleConfig(applicationId)
    const minPods = clampMinPods(
      scheduledSlot.minPods,
      hardLimits?.minPods ?? null,
      hardLimits?.maxPods ?? null
    )
    if (minPods !== scheduledSlot.minPods) {
      app.log.warn({
        applicationId,
        planMinPods: scheduledSlot.minPods,
        enforcedMinPods: minPods
      }, 'scheduled slots were re-clamped during enforcement')
    }
    await app.store.saveSoftLimits(applicationId, {
      min: minPods,
      max: null
    }, softLimitTtlSeconds)

    await app.enforceScalingLimits(applicationId)
  }

  async function applyScheduledLimits (now) {
    const applicationIds = await getScheduleApplicationIds()
    await Promise.all(applicationIds.map(async (applicationId) => {
      try {
        await applyAppScheduledLimits(applicationId, now)
      } catch (err) {
        app.log.error(
          { err, applicationId },
          'scheduled limits application failed'
        )
      }
    }))
  }

  function updateAllAppScheduledSlotsWithRetry (signal) {
    return retry(
      updateAllAppScheduledSlots,
      {
        retries: UPDATE_RETRIES,
        minTimeout: UPDATE_MIN_TIMEOUT,
        maxTimeout: UPDATE_MAX_TIMEOUT,
        onError: (err, retryDetails) => {
          app.log.error(
            { err, ...retryDetails },
            'scheduled slots update attempt failed'
          )
        },
        signal
      }
    )
  }

  async function runScheduler () {
    const { signal } = controller
    let nextSlotsUpdateAt = null

    while (!signal.aborted) {
      const now = Date.now()

      if (!nextSlotsUpdateAt || now >= nextSlotsUpdateAt) {
        try {
          await updateAllAppScheduledSlotsWithRetry(signal)
        } catch (err) {
          app.log.error({ err }, 'scheduled slots update failed')
        }

        nextSlotsUpdateAt = getClusterDate(now, clusterTimezone)
          .plus({ days: 1 })
          .startOf('day')
          .toMillis()
      }
      if (signal.aborted) return

      try {
        await applyScheduledLimits(now)
      } catch (err) {
        app.log.error({ err }, 'scheduled limits application failed')
      }

      try {
        const offset = Date.now() % schedulerIntervalMs
        const timeout = schedulerIntervalMs - offset
        await sleep(timeout, null, { signal })
      } catch {
        return
      }
    }
  }

  function startScheduler () {
    if (!enabled || closed) return
    if (controller && !controller.signal.aborted) return

    controller = new AbortController()
    app.log.info({ tickMinutes }, 'Starting scheduler')
    runScheduler()
  }

  function stopScheduler () {
    if (!controller) return
    controller.abort()
    controller = null
  }

  function closeScheduler () {
    closed = true
    stopScheduler()
  }

  return {
    getScheduleApplicationIds,
    updateAppScheduledSlots,
    updateAllAppScheduledSlots,
    applyAppScheduledLimits,
    applyScheduledLimits,
    updateAllAppScheduledSlotsWithRetry,
    startScheduler,
    stopScheduler,
    closeScheduler
  }
}

async function schedulerPlugin (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  const scheduler = createScheduler(app)

  app.decorate('startScheduler', scheduler.startScheduler)
  app.decorate('stopScheduler', scheduler.stopScheduler)
  app.decorate('updateAppScheduledSlots', scheduler.updateAppScheduledSlots)

  app.addHook('onClose', async () => {
    scheduler.closeScheduler()
  })
}

const plugin = fp(schedulerPlugin, {
  name: 'scheduler',
  dependencies: ['env', 'store', 'scale-config']
})

module.exports = plugin
module.exports.createScheduler = createScheduler
