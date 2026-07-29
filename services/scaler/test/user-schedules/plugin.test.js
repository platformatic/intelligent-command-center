'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { DateTime } = require('luxon')
const { buildServer } = require('../helper')
const {
  getAppScheduledSlots,
  seedAlgorithmSuggestion
} = require('../schedule-fixtures')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function getTodayTs (hour) {
  return Math.floor(Date.now() / DAY_MS) * DAY_MS + hour * HOUR_MS
}

async function createDailyUserSchedule (server, applicationId, overrides = {}) {
  const { id } = await server.createUserSchedule(applicationId, {
    name: 'Daily capacity',
    startsAt: new Date(getTodayTs(14)).toISOString(),
    durationMinutes: 120,
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    minPods: 12,
    ...overrides
  })
  const userSchedules = await server.platformatic.entities.userSchedule.find({
    fields: ['id', 'scheduleId'],
    where: { id: { eq: id } },
    limit: 1
  })
  return userSchedules[0]
}

test('user schedule rebuilds scheduled slots with hard-limit clamping', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  await server.platformatic.entities.applicationScaleConfig.save({
    input: { applicationId, minPods: 1, maxPods: 8 }
  })

  const userSchedule = await createDailyUserSchedule(server, applicationId)
  const scheduledSlots = await getAppScheduledSlots(
    server,
    applicationId,
    getTodayTs(0),
    getTodayTs(23)
  )

  assert.ok(scheduledSlots.length > 0)
  assert.ok(scheduledSlots.every((scheduledSlot) => {
    return scheduledSlot.minPods === 8 &&
      scheduledSlot.unclampedMinPods === 12 &&
      scheduledSlot.scheduleId === userSchedule.scheduleId
  }))
})

test('user schedules outrank algorithm schedules', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const candidate = await seedAlgorithmSuggestion(server, applicationId, {
    timeWindowNumber: 15,
    keys: [],
    minPods: 6
  })
  await server.acceptSuggestion(applicationId, candidate.id)
  const userSchedule = await createDailyUserSchedule(
    server,
    applicationId,
    { durationMinutes: 60, minPods: 2 }
  )

  const scheduledSlots = await getAppScheduledSlots(
    server,
    applicationId,
    getTodayTs(14),
    getTodayTs(15)
  )
  assert.equal(scheduledSlots[0].minPods, 2)
  assert.equal(scheduledSlots[0].scheduleId, userSchedule.scheduleId)
})

test('stores and expands a user schedule in the submitted timezone', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const timezone = 'Australia/Sydney'
  const startsAt = DateTime.now()
    .setZone(timezone)
    .plus({ days: 1 })
    .startOf('day')
    .plus({ hours: 9 })
  const { id } = await server.createUserSchedule(applicationId, {
    name: 'Sydney mornings',
    startsAt: startsAt.toUTC().toISO(),
    durationMinutes: 60,
    rrule: 'FREQ=DAILY',
    timezone,
    minPods: 4
  })
  const userScheduleRows = await server.platformatic.entities.userSchedule.find({
    fields: ['id', 'scheduleId'],
    where: { id: { eq: id } },
    limit: 1
  })
  const userSchedule = userScheduleRows[0]

  const scheduleRows = await server.platformatic.entities.schedule.find({
    where: { id: { eq: userSchedule.scheduleId } },
    limit: 1
  })
  assert.equal(scheduleRows[0].timezone, timezone)
  assert.deepEqual(scheduleRows[0].rrules, ['FREQ=DAILY'])

  const scheduledSlots = await getAppScheduledSlots(
    server,
    applicationId,
    startsAt.toMillis(),
    startsAt.plus({ days: 2 }).toMillis()
  )
  assert.ok(scheduledSlots.length > 0)
  assert.ok(scheduledSlots.every((scheduledSlot) => {
    return DateTime.fromJSDate(scheduledSlot.slotStart, { zone: timezone }).hour === 9
  }))
})

test('user schedule cancellation keeps history, disables its schedule and rebuilds', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const otherApplicationId = randomUUID()
  const userSchedule = await createDailyUserSchedule(server, applicationId)

  await assert.rejects(
    () => server.cancelUserSchedule(otherApplicationId, userSchedule.id),
    /not found/i
  )
  await server.cancelUserSchedule(applicationId, userSchedule.id)

  const userScheduleRows = await server.platformatic.entities.userSchedule.find({
    where: { id: { eq: userSchedule.id } },
    limit: 1
  })
  const scheduleRows = await server.platformatic.entities.schedule.find({
    where: { id: { eq: userSchedule.scheduleId } },
    limit: 1
  })
  assert.equal(userScheduleRows[0].status, 'cancelled')
  assert.ok(userScheduleRows[0].endedAt)
  assert.equal(scheduleRows[0].isActive, false)
  assert.equal(
    (await getAppScheduledSlots(
      server,
      applicationId,
      getTodayTs(0),
      getTodayTs(23)
    )).length,
    0
  )
})

test('suggestions and user schedules are returned by separate APIs', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const candidate = await seedAlgorithmSuggestion(server, applicationId, {
    timeWindowNumber: 1,
    keys: [],
    minPods: 6
  })
  await server.acceptSuggestion(applicationId, candidate.id)
  await createDailyUserSchedule(server, applicationId, { minPods: 4 })

  const { acceptedSuggestions } = await server.getSuggestions(applicationId)
  assert.equal(acceptedSuggestions.length, 1)

  const userSchedules = await server.getUserSchedules(applicationId)
  assert.equal(userSchedules.length, 1)
  assert.deepEqual(Object.keys(userSchedules[0]).sort(), [
    'expiresAt',
    'id',
    'minPods',
    'name',
    'startsAt',
    'status',
    'timezone'
  ])
})

test('one-shot schedules become outdated without a status mutation', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const startsAtTs = getTodayTs(14)
  const userSchedule = await createDailyUserSchedule(
    server,
    applicationId,
    {
      startsAt: new Date(startsAtTs).toISOString(),
      durationMinutes: 60,
      rrule: null
    }
  )

  assert.equal(
    (await server.getUserSchedules(applicationId, startsAtTs)).length,
    1
  )
  assert.equal(
    (await server.getUserSchedules(
      applicationId,
      startsAtTs + HOUR_MS
    )).length,
    0
  )
  const sourceRows = await server.platformatic.entities.userSchedule.find({
    where: { id: { eq: userSchedule.id } },
    limit: 1
  })
  const scheduleRows = await server.platformatic.entities.schedule.find({
    where: { id: { eq: userSchedule.scheduleId } },
    limit: 1
  })
  assert.equal(sourceRows[0].status, 'active')
  assert.equal(
    sourceRows[0].expiresAt.getTime(),
    scheduleRows[0].expiresAt.getTime()
  )
})
