'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const {
  createScheduler
} = require('../../plugins/planner/scheduler')

function buildSchedulerApp (tickMinutes) {
  return {
    env: {
      PLT_SCALER_SCHEDULER_ENABLED: false,
      PLT_SCALER_TIME_SLOT_TIMEZONE: 'UTC',
      PLT_SCALER_SCHEDULER_TICK_MINUTES: tickMinutes,
      PLT_SCALER_TIME_WINDOW_MINUTES: 60,
      PLT_SCALER_PATTERN_PREDICTION_DAYS: 14
    },
    platformatic: {
      sql: {},
      db: {},
      entities: {
        schedule: {},
        scheduledSlot: {}
      }
    }
  }
}

test('scheduler accepts tick intervals that divide one hour', () => {
  for (const tickMinutes of [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60]) {
    assert.doesNotThrow(() => {
      createScheduler(buildSchedulerApp(tickMinutes))
    })
  }
})

test('scheduler rejects invalid tick intervals', () => {
  for (const tickMinutes of [0, 7, 8, 9, 11, 13, 61, 1.5, -1]) {
    assert.throws(() => {
      createScheduler(buildSchedulerApp(tickMinutes))
    })
  }
})

test('updates each time window in a separate transaction', async () => {
  for (const timeWindowMinutes of [60, 5]) {
    const app = buildSchedulerApp(30)
    app.env.PLT_SCALER_TIME_WINDOW_MINUTES = timeWindowMinutes
    app.platformatic.entities.schedule.find = async () => []
    app.platformatic.entities.scheduledSlot.delete = async () => {}
    app.getScaleConfig = async () => null

    let transactionsCount = 0
    app.platformatic.db.tx = async (operation) => {
      transactionsCount++
      await operation({})
    }

    const scheduler = createScheduler(app)
    await scheduler.updateAppScheduledSlots(randomUUID())

    assert.equal(transactionsCount, 24 * 60 / timeWindowMinutes)
  }
})

test('coalesces concurrent scheduled-slot updates into one pending update', async () => {
  const app = buildSchedulerApp(30)
  app.platformatic.entities.schedule.find = async () => []
  app.platformatic.entities.scheduledSlot.delete = async () => {}
  app.platformatic.db.tx = async (operation) => operation({})

  let startFirstUpdate
  const firstUpdateStarted = new Promise((resolve) => {
    startFirstUpdate = resolve
  })
  let finishFirstUpdate
  const firstUpdateFinished = new Promise((resolve) => {
    finishFirstUpdate = resolve
  })
  let scaleConfigReads = 0
  app.getScaleConfig = async () => {
    scaleConfigReads++
    if (scaleConfigReads === 1) {
      startFirstUpdate()
      await firstUpdateFinished
    }
    return null
  }

  const scheduler = createScheduler(app)
  const applicationId = randomUUID()
  const runningUpdatePromise = scheduler.updateAppScheduledSlots(applicationId)
  await firstUpdateStarted

  const pendingUpdatePromises = Array.from({ length: 5 }, () => {
    return scheduler.updateAppScheduledSlots(applicationId)
  })

  finishFirstUpdate()
  await Promise.all([
    runningUpdatePromise,
    ...pendingUpdatePromises
  ])

  assert.equal(scaleConfigReads, 2)
})
