'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServerWithPlugins } = require('./helper')

const envPlugin = require('../plugins/env')
const authPlugin = require('../plugins/auth')
const storePlugin = require('../plugins/store')
const patternConfigPlugin = require('../plugins/planner/pattern-config')
const timeWindowCategoriesPlugin = require('../plugins/planner/time-window-categories')
const timeSlotBucketPlugin = require('../plugins/planner/time-slot-bucket')
const timeSlotStatsPlugin = require('../plugins/planner/time-slot-stats')
const patternPredictorPlugin = require('../plugins/planner/predictions')
const scaleConfigsPlugin = require('../plugins/scale-configs')
const schedulerPlugin = require('../plugins/planner/scheduler')
const suggestionsPlugin = require('../plugins/planner/suggestions')
const userSchedulesPlugin = require('../plugins/planner/user-schedules')
const plannerPlugin = require('../plugins/planner/planner')
const plannerRoutes = require('../routes/planner')
const { getSlotId } = require('../lib/ids')

const HOUR = 60 * 60 * 1000

const PLUGINS = [
  envPlugin,
  authPlugin,
  storePlugin,
  patternConfigPlugin,
  timeWindowCategoriesPlugin,
  timeSlotBucketPlugin,
  timeSlotStatsPlugin,
  scaleConfigsPlugin,
  schedulerPlugin,
  suggestionsPlugin,
  userSchedulesPlugin,
  patternPredictorPlugin,
  plannerPlugin,
  plannerRoutes
]

const ENV = {
  PLT_SCALER_ALGORITHM_VERSION: 'v2',
  PLT_SCALER_TIME_WINDOW_MINUTES: '60'
}

async function seedApp (server) {
  const { entities } = server.platformatic
  const applicationId = randomUUID()
  const base = Date.UTC(2026, 6, 10)

  const statInputs = []
  for (let i = 0; i < 4; i++) {
    const slotStart = base + i * HOUR
    statInputs.push({
      id: getSlotId('stats', applicationId, slotStart),
      applicationId,
      slotStart: new Date(slotStart),
      slotEnd: new Date(slotStart + HOUR),
      slotOfDay: i + 1,
      localSlotOfDay: i + 1,
      pods: 5 + i,
      actualPods: 5 + i
    })
  }
  await entities.timeWindowStat.insert({ inputs: statInputs })

  const predInputs = []
  for (let i = 0; i < 3; i++) {
    const slotStart = base + (24 + i) * HOUR
    predInputs.push({
      id: getSlotId('pred', applicationId, slotStart),
      applicationId,
      slotStart: new Date(slotStart),
      slotEnd: new Date(slotStart + HOUR),
      slotOfDay: i + 1,
      percentile: 'p90',
      predictedPods: 7 + i
    })
  }
  await entities.timeWindowPrediction.insert({ inputs: predInputs })

  return { applicationId, base }
}

const range = (fromMs, toMs) =>
  `from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(toMs).toISOString())}`

test('planner/history is range-bounded, ordered, camelCased', async (t) => {
  const server = await buildServerWithPlugins(t, ENV, PLUGINS)
  const { applicationId, base } = await seedApp(server)

  // Bounds are inclusive: start at +1h (drops the first row), stop 1s short of nothing relevant.
  const res = await server.inject({
    method: 'GET',
    url: `/applications/${applicationId}/planner/history?${range(base + HOUR, base + 3 * HOUR)}`
  })
  assert.equal(res.statusCode, 200, res.body)
  const body = res.json()
  assert.equal(body.length, 3)
  assert.deepEqual(body.map((r) => r.pods), [6, 7, 8])
  assert.ok(body.every((r) => r.id && r.slotStart && typeof r.actualPods === 'number'))
})

test('planner/predictions returns the configured percentile rows without filtering', async (t) => {
  const server = await buildServerWithPlugins(t, ENV, PLUGINS)
  const { applicationId, base } = await seedApp(server)

  // No percentile filter — the table only ever holds the configured percentile's rows (the
  // upsert is keyed on app + slot_start). The old frontend `percentile.eq=p50` filter silently
  // returned nothing whenever PLT_SCALER_PATTERN_PERCENTILE wasn't p50; these routes fix that.
  const res = await server.inject({
    method: 'GET',
    url: `/applications/${applicationId}/planner/predictions?${range(base + 24 * HOUR, base + 25 * HOUR)}`
  })
  assert.equal(res.statusCode, 200, res.body)
  const body = res.json()
  assert.equal(body.length, 2)
  assert.deepEqual(body.map((r) => r.predictedPods), [7, 8])
})

test('planner/config carries the cluster timezone, window size and legend', async (t) => {
  const server = await buildServerWithPlugins(
    t,
    { ...ENV, PLT_SCALER_TIME_SLOT_TIMEZONE: 'Europe/Berlin' },
    PLUGINS
  )
  const applicationId = randomUUID()

  const res = await server.inject({
    method: 'GET',
    url: `/applications/${applicationId}/planner/config`
  })
  assert.equal(res.statusCode, 200, res.body)
  const body = res.json()
  assert.equal(body.clusterTimezone, 'Europe/Berlin')
  assert.equal(body.windowMinutes, 60)
  assert.equal(body.categories, null) // no pattern config row yet — still a well-formed payload
})

test('scheduled slots use the generated entity route', async (t) => {
  const server = await buildServerWithPlugins(t, ENV, PLUGINS)
  const { applicationId, base } = await seedApp(server)
  const { entities } = server.platformatic
  const schedule = await entities.schedule.save({
    input: {
      applicationId,
      minPods: 4,
      priority: 0,
      keys: [],
      startsAt: new Date(base),
      durationMinutes: 60,
      timezone: 'UTC',
      rrules: [],
      isActive: true
    }
  })
  await entities.scheduledSlot.save({
    input: {
      id: getSlotId('sched', applicationId, base),
      applicationId,
      scheduleId: schedule.id,
      slotStart: new Date(base),
      slotEnd: new Date(base + HOUR),
      timeWindowNumber: 1,
      minPods: 4,
      unclampedMinPods: 4
    }
  })

  const query = new URLSearchParams()
  query.set('where.applicationId.eq', applicationId)
  query.set('where.slotStart.gte', new Date(base).toISOString())
  query.set('where.slotStart.lte', new Date(base + HOUR).toISOString())
  query.set('orderby.slotStart', 'asc')
  query.set('fields', 'slotStart,minPods,scheduleId')
  query.set('limit', '5000')

  const response = await server.inject({
    method: 'GET',
    url: `/scheduledSlots?${query.toString()}`
  })
  assert.equal(response.statusCode, 200, response.body)
  const scheduledSlots = response.json()
  assert.equal(scheduledSlots.length, 1)
  assert.equal(scheduledSlots[0].scheduleId, schedule.id)
})

test('range routes reject a missing range', async (t) => {
  const server = await buildServerWithPlugins(t, ENV, PLUGINS)
  for (const path of ['history', 'predictions']) {
    const res = await server.inject({ method: 'GET', url: `/applications/x/planner/${path}` })
    assert.equal(res.statusCode, 400, `${path} requires from/to`)
  }
})
