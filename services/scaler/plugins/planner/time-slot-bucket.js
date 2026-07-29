'use strict'

const fp = require('fastify-plugin')
const errors = require('../../lib/errors')

function validateSlotMinutes (timeSlotMinutes) {
  const isValid = Number.isInteger(timeSlotMinutes) &&
    timeSlotMinutes >= 1 &&
    timeSlotMinutes <= 60 &&
    60 % timeSlotMinutes === 0

  if (!isValid) {
    throw new errors.INVALID_TIME_SLOT(timeSlotMinutes)
  }
}

function validatePodCounts (podCounts) {
  const isValid = Number.isInteger(podCounts?.unclamped) &&
    podCounts.unclamped >= 0 &&
    Number.isInteger(podCounts?.actual) &&
    podCounts.actual >= 0

  if (!isValid) {
    const podCountsDescription = `unclamped=${podCounts?.unclamped}, actual=${podCounts?.actual}`
    throw new errors.INVALID_POD_COUNTS(podCountsDescription)
  }
}

function getTimeSlotStart (timestamp, timeSlotDurationMs) {
  return Math.floor(timestamp / timeSlotDurationMs) * timeSlotDurationMs
}

function getTimeSlotTransition (openTimeSlotStart, timeSlotStart, timeSlotDurationMs) {
  if (openTimeSlotStart == null) return 'first'
  if (timeSlotStart === openTimeSlotStart) return 'append'
  if (timeSlotStart === openTimeSlotStart + timeSlotDurationMs) return 'rollover'
  if (timeSlotStart > openTimeSlotStart + timeSlotDurationMs) return 'gap'
  return 'stale'
}

module.exports = fp(async function (app) {
  const timeSlotMinutes = app.env.PLT_SCALER_TIME_SLOT_MINUTES
  validateSlotMinutes(timeSlotMinutes)

  const timeSlotDurationSec = timeSlotMinutes * 60
  const timeSlotDurationMs = timeSlotDurationSec * 1000
  const timeSlotBucketTtlSeconds = timeSlotDurationSec * 3

  async function rotateTimeSlotBucketIfNeeded ({
    applicationId,
    timeSlotBucket,
    timeSlotStart,
    timeSlotTransition,
    podCounts
  }) {
    if (timeSlotTransition === 'append') return

    if (timeSlotTransition === 'first' || timeSlotTransition === 'gap') {
      await app.store.createTimeSlotBucket({
        applicationId,
        slotStart: timeSlotStart,
        isFirstTimeSlot: true,
        initialPodCounts: null,
        ttlSeconds: timeSlotBucketTtlSeconds
      })
      return
    }

    const latestPodCounts = timeSlotBucket.targets.length
      ? timeSlotBucket.targets[timeSlotBucket.targets.length - 1]
      : podCounts

    await app.store.createTimeSlotBucket({
      applicationId,
      slotStart: timeSlotStart,
      isFirstTimeSlot: false,
      initialPodCounts: {
        timestamp: timeSlotStart,
        unclamped: latestPodCounts.unclamped,
        actual: latestPodCounts.actual
      },
      ttlSeconds: timeSlotBucketTtlSeconds
    })
  }

  app.decorate('getTimeSlotBucket', async (applicationId) => {
    return app.store.getTimeSlotBucket(applicationId)
  })

  app.decorate('isTimeSlotBucketClosed', async (applicationId, timestamp) => {
    const timeSlotBucket = await app.getTimeSlotBucket(applicationId)
    if (!timeSlotBucket || timeSlotBucket.isFirstTimeSlot) return false

    const timeSlotStart = getTimeSlotStart(timestamp, timeSlotDurationMs)
    const timeSlotTransition = getTimeSlotTransition(
      timeSlotBucket.slotStart,
      timeSlotStart,
      timeSlotDurationMs
    )

    return timeSlotTransition === 'rollover'
  })

  app.decorate('updateTimeSlotBucket', async (applicationId, podCounts, timestamp) => {
    validatePodCounts(podCounts)

    const { unclamped, actual } = podCounts

    const timeSlotBucket = await app.getTimeSlotBucket(applicationId)
    const openTimeSlotStart = timeSlotBucket?.slotStart ?? null

    const timeSlotStart = getTimeSlotStart(timestamp, timeSlotDurationMs)
    const timeSlotTransition = getTimeSlotTransition(
      openTimeSlotStart,
      timeSlotStart,
      timeSlotDurationMs
    )

    if (timeSlotTransition === 'stale') return

    await rotateTimeSlotBucketIfNeeded({
      applicationId,
      timeSlotBucket,
      timeSlotStart,
      timeSlotTransition,
      podCounts
    })

    await app.store.appendTimeSlotBucket({
      applicationId,
      timestamp,
      unclamped,
      actual,
      ttlSeconds: timeSlotBucketTtlSeconds
    })
  })
}, {
  name: 'time-slot-bucket',
  dependencies: ['env', 'store']
})
