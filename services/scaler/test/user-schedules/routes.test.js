'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer } = require('../helper')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

test('user schedule HTTP create and cancel lifecycle', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const applicationId = randomUUID()
  const startsAtTs = Math.floor(Date.now() / DAY_MS) * DAY_MS + 14 * HOUR_MS

  const createResponse = await server.inject({
    method: 'POST',
    url: `/applications/${applicationId}/user-schedules`,
    payload: {
      name: 'Evening capacity',
      startsAt: new Date(startsAtTs).toISOString(),
      durationMinutes: 60,
      rrule: 'FREQ=DAILY',
      timezone: 'UTC',
      minPods: 5
    }
  })
  assert.equal(createResponse.statusCode, 200, createResponse.body)
  const userSchedule = createResponse.json()
  assert.deepEqual(Object.keys(userSchedule), ['id'])

  const getUserSchedulesResponse = await server.inject({
    method: 'GET',
    url: `/applications/${applicationId}/user-schedules`
  })
  assert.equal(getUserSchedulesResponse.statusCode, 200)
  assert.deepEqual(
    Object.keys(getUserSchedulesResponse.json()[0]).sort(),
    [
      'expiresAt',
      'id',
      'minPods',
      'name',
      'startsAt',
      'status',
      'timezone'
    ]
  )

  const detailsResponse = await server.inject({
    method: 'GET',
    url: `/applications/${applicationId}/user-schedules/${userSchedule.id}/details`
  })
  assert.equal(detailsResponse.statusCode, 200, detailsResponse.body)
  assert.ok(detailsResponse.json().occurrences.length > 0)

  const otherApplicationDetailsResponse = await server.inject({
    method: 'GET',
    url: `/applications/${randomUUID()}/user-schedules/${userSchedule.id}/details`
  })
  assert.equal(otherApplicationDetailsResponse.statusCode, 404)

  const invalidResponse = await server.inject({
    method: 'POST',
    url: `/applications/${applicationId}/user-schedules`,
    payload: {
      name: 'Invalid',
      startsAt: new Date(startsAtTs + 5 * 60 * 1000).toISOString(),
      durationMinutes: 60,
      timezone: 'UTC',
      minPods: 5
    }
  })
  assert.equal(invalidResponse.statusCode, 400)
  assert.equal(
    invalidResponse.json().code,
    'PLT_SCALER_USER_SCHEDULE_INVALID_TIME'
  )

  const invalidMinPodsResponse = await server.inject({
    method: 'POST',
    url: `/applications/${applicationId}/user-schedules`,
    payload: {
      name: 'Invalid',
      startsAt: new Date(startsAtTs).toISOString(),
      durationMinutes: 60,
      timezone: 'UTC',
      minPods: 0
    }
  })
  assert.equal(invalidMinPodsResponse.statusCode, 400)

  const cancelResponse = await server.inject({
    method: 'POST',
    url: `/applications/${applicationId}/user-schedules/${userSchedule.id}/cancel`
  })
  assert.equal(cancelResponse.statusCode, 200)
  assert.equal(cancelResponse.json().status, 'cancelled')
})
