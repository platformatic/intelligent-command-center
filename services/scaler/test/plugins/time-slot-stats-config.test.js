'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const timeSlotStatsPlugin = require('../../plugins/planner/time-slot-stats')

const DEFAULT_ENV = {
  PLT_SCALER_TIME_SLOT_MINUTES: 5,
  PLT_SCALER_TIME_SLOT_TIMEZONE: 'UTC',
  PLT_SCALER_TIME_WINDOW_MINUTES: 60,
  PLT_SCALER_PATTERN_PERCENTILE: 'p50'
}

async function buildApp (t, env) {
  const app = fastify()
  t.after(() => app.close())
  app.register(fp(async function (app) {
    app.decorate('env', { ...DEFAULT_ENV, ...env })
  }, { name: 'env' }))
  app.register(fp(async function (app) {
    app.decorate('getTimeSlotBucket', async () => null)
    app.decorate('isTimeSlotBucketClosed', async () => false)
    app.decorate('updateTimeSlotBucket', async () => {})
  }, { name: 'time-slot-bucket' }))
  app.register(fp(async function (app) {
    app.decorate('updateTimeWindowCategories', async () => {})
  }, { name: 'time-window-categories' }))
  app.register(timeSlotStatsPlugin)
  await app.ready()
  return app
}

test('validates the configured time-window duration', async (t) => {
  await assert.rejects(
    buildApp(t, { PLT_SCALER_TIME_WINDOW_MINUTES: 25 }),
    (error) => error.code === 'PLT_SCALER_INVALID_TIME_WINDOW'
  )
})

test('validates the configured time-slot timezone', async (t) => {
  await assert.rejects(
    buildApp(t, { PLT_SCALER_TIME_SLOT_TIMEZONE: 'Mars/Phobos' }),
    (error) => error.code === 'PLT_SCALER_INVALID_TIME_SLOT_TIMEZONE'
  )
})

test('keeps the closed bucket when its stats cannot be persisted', async (t) => {
  const events = []
  const timeSlotStart = Date.UTC(2026, 0, 1, 0, 0)
  const closedTimeSlotBucket = {
    slotStart: timeSlotStart,
    targets: [{ timestamp: timeSlotStart, unclamped: 2, actual: 1 }]
  }

  const app = fastify({ logger: false })
  t.after(() => app.close())
  app.register(fp(async function (app) {
    app.decorate('env', DEFAULT_ENV)
    app.decorate('platformatic', {
      entities: {
        timeSlotStat: {
          async save () {
            events.push('save stats')
            throw new Error('database unavailable')
          }
        }
      }
    })
  }, { name: 'env' }))
  app.register(fp(async function (app) {
    app.decorate('getTimeSlotBucket', async () => {
      events.push('get bucket')
      return closedTimeSlotBucket
    })
    app.decorate('isTimeSlotBucketClosed', async () => {
      events.push('check bucket')
      return true
    })
    app.decorate('updateTimeSlotBucket', async () => {
      events.push('update bucket')
    })
  }, { name: 'time-slot-bucket' }))
  app.register(fp(async function (app) {
    app.decorate('updateTimeWindowCategories', async () => {})
  }, { name: 'time-window-categories' }))
  app.register(timeSlotStatsPlugin)
  await app.ready()

  await app.recordTimeSlotStats({
    applicationId: '00000000-0000-0000-0000-000000000001',
    podCounts: { unclamped: 3, actual: 2 },
    timestamp: timeSlotStart + 5 * 60 * 1000
  })

  assert.deepEqual(events, ['check bucket', 'get bucket', 'save stats'])
})
