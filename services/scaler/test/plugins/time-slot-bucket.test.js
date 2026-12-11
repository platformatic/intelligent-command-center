'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const timeSlotBucketPlugin = require('../../plugins/planner/time-slot-bucket')

const TIME_SLOT_MINUTES = 5
const TIME_SLOT_DURATION_MS = TIME_SLOT_MINUTES * 60 * 1000

async function buildApp (t, timeSlotMinutes = TIME_SLOT_MINUTES) {
  let timeSlotBucket = null
  const store = {
    async getTimeSlotBucket () {
      return timeSlotBucket
    },
    async createTimeSlotBucket ({ slotStart, isFirstTimeSlot, initialPodCounts }) {
      timeSlotBucket = {
        slotStart,
        isFirstTimeSlot,
        targets: initialPodCounts ? [{ metrics: {}, ...initialPodCounts }] : []
      }
    },
    async appendTimeSlotBucket ({ timestamp, unclamped, actual, rps = null, metrics = {} }) {
      timeSlotBucket.targets.push({ timestamp, unclamped, actual, rps, metrics })
    }
  }

  const app = fastify()
  t.after(() => app.close())
  app.register(fp(async function (app) {
    app.decorate('env', { PLT_SCALER_TIME_SLOT_MINUTES: timeSlotMinutes })
  }, { name: 'env' }))
  app.register(fp(async function (app) {
    app.decorate('store', store)
  }, { name: 'store' }))
  app.register(timeSlotBucketPlugin)
  await app.ready()
  return { app, getTimeSlotBucket: () => timeSlotBucket }
}

async function updateTimeSlotBucket (app, applicationId, podCounts, timestamp) {
  const isTimeSlotBucketClosed = await app.isTimeSlotBucketClosed(applicationId, timestamp)

  let closedTimeSlotBucket = null
  if (isTimeSlotBucketClosed) {
    closedTimeSlotBucket = await app.getTimeSlotBucket(applicationId)
  }

  await app.updateTimeSlotBucket({ applicationId, podCounts, timestamp })
  return closedTimeSlotBucket
}

test('validates the configured time-slot duration', async (t) => {
  await assert.rejects(
    buildApp(t, 7),
    (error) => error.code === 'PLT_SCALER_INVALID_TIME_SLOT'
  )
})

test('rejects invalid pod counts before updating the bucket', async (t) => {
  const { app, getTimeSlotBucket } = await buildApp(t)
  const invalidPodCounts = [
    { unclamped: NaN, actual: 1 },
    { unclamped: 1, actual: Infinity },
    { unclamped: -1, actual: 1 },
    { unclamped: 1.5, actual: 1 },
    { unclamped: 1 }
  ]

  for (const podCounts of invalidPodCounts) {
    await assert.rejects(
      app.updateTimeSlotBucket({ applicationId: 'application-1', podCounts, timestamp: Date.now() }),
      (error) => error.code === 'PLT_SCALER_INVALID_POD_COUNTS'
    )
  }

  assert.equal(getTimeSlotBucket(), null)
})

test('updates the bucket and returns only a complete time slot', async (t) => {
  const { app, getTimeSlotBucket } = await buildApp(t)
  const timeSlotStart = Date.UTC(2026, 0, 1, 10, 0, 0)

  const firstTimeSlot = await updateTimeSlotBucket(
    app,
    'application-1',
    { unclamped: 2, actual: 1 },
    timeSlotStart + 1000
  )
  assert.equal(firstTimeSlot, null)

  await updateTimeSlotBucket(
    app,
    'application-1',
    { unclamped: 3, actual: 2 },
    timeSlotStart + 2000
  )
  assert.equal(getTimeSlotBucket().targets.length, 2)

  const skippedTimeSlot = await updateTimeSlotBucket(
    app,
    'application-1',
    { unclamped: 4, actual: 3 },
    timeSlotStart + TIME_SLOT_DURATION_MS
  )
  assert.equal(skippedTimeSlot, null)

  const isTimeSlotBucketClosed = await app.isTimeSlotBucketClosed(
    'application-1',
    timeSlotStart + 2 * TIME_SLOT_DURATION_MS
  )
  const closedTimeSlot = await app.getTimeSlotBucket('application-1')

  assert.equal(isTimeSlotBucketClosed, true)
  assert.equal(
    getTimeSlotBucket().slotStart,
    timeSlotStart + TIME_SLOT_DURATION_MS,
    'checking the bucket must not replace it'
  )
  assert.equal(closedTimeSlot.slotStart, timeSlotStart + TIME_SLOT_DURATION_MS)
  assert.equal(closedTimeSlot.isFirstTimeSlot, false)
  assert.deepEqual(closedTimeSlot.targets, [
    { timestamp: timeSlotStart + TIME_SLOT_DURATION_MS, unclamped: 3, actual: 2, rps: null, metrics: {} },
    { timestamp: timeSlotStart + TIME_SLOT_DURATION_MS, unclamped: 4, actual: 3, rps: null, metrics: {} }
  ])

  await app.updateTimeSlotBucket({
    applicationId: 'application-1',
    podCounts: { unclamped: 5, actual: 4 },
    timestamp: timeSlotStart + 2 * TIME_SLOT_DURATION_MS
  })
  assert.equal(getTimeSlotBucket().slotStart, timeSlotStart + 2 * TIME_SLOT_DURATION_MS)
})

test('the entry starting the next slot carries the last metrics of the live services and the requests per second', async (t) => {
  const { app, getTimeSlotBucket } = await buildApp(t)
  const timeSlotStart = Date.UTC(2026, 0, 1, 10, 0, 0)
  const nextTimeSlotStart = timeSlotStart + TIME_SLOT_DURATION_MS

  await app.updateTimeSlotBucket({
    applicationId: 'application-1',
    podCounts: { unclamped: 2, actual: 1 },
    metrics: { a: { elu: 0.9, heap: 10 }, b: { elu: 0.2 } },
    timestamp: timeSlotStart + 1000
  })
  await app.updateTimeSlotBucket({
    applicationId: 'application-1',
    podCounts: { unclamped: 2, actual: 1 },
    metrics: { a: { heap: 20 }, c: {} },
    rps: { application: 12.5, services: { a: 10 } },
    timestamp: timeSlotStart + 2000
  })
  await app.updateTimeSlotBucket({
    applicationId: 'application-1',
    podCounts: { unclamped: 3, actual: 2 },
    metrics: { a: { elu: 0.4 }, c: { elu: 0.1 } },
    timestamp: nextTimeSlotStart + 1000
  })

  assert.deepEqual(getTimeSlotBucket().targets, [
    {
      timestamp: nextTimeSlotStart,
      unclamped: 2,
      actual: 1,
      rps: 12.5,
      metrics: { a: { elu: 0.9, heap: 20, rps: 10 }, c: {} }
    },
    {
      timestamp: nextTimeSlotStart + 1000,
      unclamped: 3,
      actual: 2,
      rps: null,
      metrics: { a: { elu: 0.4 }, c: { elu: 0.1 } }
    }
  ])
})
