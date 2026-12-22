'use strict'

// These tests start the scaler with the v2 algorithm, which is not in the OSS version.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer } = require('../helper')
const {
  createScheduler
} = require('../../plugins/planner/scheduler')

test('exposes scheduler decorators', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  t.after(() => server.close())
  const methods = [
    'updateAppScheduledSlots',
    'startScheduler',
    'stopScheduler'
  ]
  for (const method of methods) {
    assert.equal(typeof server[method], 'function', method)
  }

  const privateMethods = [
    'getActiveAppSchedules',
    'getScheduleApplicationIds',
    'updateAllAppScheduledSlots',
    'applyAppScheduledLimits',
    'applyScheduledLimits',
    'updateAllAppScheduledSlotsWithRetry'
  ]
  for (const method of privateMethods) {
    assert.equal(server.hasDecorator(method), false, method)
  }
})

test('scheduled slots update retries failures internally', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  t.after(() => server.close())

  const applicationId = randomUUID()
  await server.platformatic.entities.schedule.save({
    input: {
      applicationId,
      minPods: 1,
      priority: 0,
      keys: [],
      startsAt: new Date(0),
      durationMinutes: 60,
      timezone: 'UTC',
      rrules: [],
      expiresAt: null,
      isActive: false
    }
  })

  let calls = 0
  let shouldFail = true
  const getScaleConfig = server.getScaleConfig
  server.getScaleConfig = async (...args) => {
    calls++
    if (shouldFail) {
      shouldFail = false
      throw new Error('boom')
    }
    return getScaleConfig.call(server, ...args)
  }
  const scheduler = createScheduler(server)

  await scheduler.updateAllAppScheduledSlotsWithRetry()
  assert.equal(calls, 2)
})

test('scheduler tick updates slots before applying limits', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SCHEDULER_ENABLED: 'true',
    PLT_SCALER_TIME_SLOT_TIMEZONE: 'UTC',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60'
  })
  t.after(() => server.close())
  server.stopScheduler()
  server.stopPredictionUpdates()

  const applicationId = randomUUID()
  const hourMs = 60 * 60 * 1000
  const slotStartTs = Math.floor(Date.now() / hourMs) * hourMs
  await server.platformatic.entities.schedule.save({
    input: {
      applicationId,
      minPods: 3,
      priority: 0,
      keys: [],
      startsAt: new Date(slotStartTs),
      durationMinutes: 60,
      timezone: 'UTC',
      rrules: ['FREQ=DAILY'],
      expiresAt: null,
      isActive: true
    }
  })

  const operations = []
  let resolveAppliedLimits
  const appliedLimits = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('scheduler tick timed out'))
    }, 5000)
    resolveAppliedLimits = () => {
      clearTimeout(timeout)
      resolve()
    }
  })
  server.updatePredictions = async () => {
    assert.fail('the scheduler must not update predictions')
  }
  server.enforceScalingLimits = async (currentApplicationId) => {
    if (currentApplicationId !== applicationId) return
    operations.push('apply')
    resolveAppliedLimits()
  }

  const scheduler = createScheduler(server)
  scheduler.startScheduler()
  try {
    await appliedLimits
  } finally {
    scheduler.stopScheduler()
  }

  assert.deepEqual(operations, ['apply'])
  assert.equal((await server.store.getSoftLimits(applicationId)).min, 3)
})

test('returns every application that has schedule history', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  t.after(() => server.close())

  const applicationIds = [randomUUID(), randomUUID()]
  for (const applicationId of [...applicationIds, applicationIds[0]]) {
    await server.platformatic.entities.schedule.save({
      input: {
        applicationId,
        minPods: 1,
        priority: 0,
        keys: [],
        startsAt: new Date(0),
        durationMinutes: 60,
        timezone: 'UTC',
        rrules: [],
        expiresAt: new Date(60 * 60 * 1000),
        isActive: false
      }
    })
  }

  const scheduler = createScheduler(server)
  const scheduleApplicationIds = await scheduler.getScheduleApplicationIds()
  for (const applicationId of applicationIds) {
    assert.ok(scheduleApplicationIds.includes(applicationId))
  }
  assert.equal(
    new Set(scheduleApplicationIds).size,
    scheduleApplicationIds.length
  )
})
