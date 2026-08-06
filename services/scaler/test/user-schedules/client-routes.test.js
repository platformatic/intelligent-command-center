'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const clientUserSchedulesRoutes = require('../../routes/client-user-schedules')

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function schedulePayload (overrides = {}) {
  const startsAt = Math.floor(Date.now() / DAY_MS) * DAY_MS + 14 * HOUR_MS
  return {
    name: 'Evening capacity',
    startsAt: new Date(startsAt).toISOString(),
    durationMinutes: 60,
    rrule: 'FREQ=DAILY',
    timezone: 'UTC',
    minPods: 5,
    ...overrides
  }
}

function deployTokenHeaders (applicationId) {
  return {
    'x-user': JSON.stringify({
      type: 'deploy-token',
      id: 'deploy-token-id',
      applicationId
    })
  }
}

async function buildTestServer (t) {
  const calls = []
  const server = fastify()
  server.decorate('env', { PLT_SCALER_ALGORITHM_VERSION: 'v2' })
  server.register(fp(async function userSchedulesPlugin (app) {
    app.decorate('createUserSchedule', async (applicationId, input) => {
      calls.push({ operation: 'create', applicationId, input })
      return { id: 'user-schedule-id' }
    })
    app.decorate('getUserSchedules', async (applicationId) => {
      calls.push({ operation: 'list', applicationId })
      return [{
        id: 'user-schedule-id',
        name: 'Evening capacity',
        minPods: 5,
        status: 'active',
        startsAt: schedulePayload().startsAt,
        timezone: 'UTC',
        expiresAt: null
      }]
    })
    app.decorate('cancelUserSchedule', async (applicationId, userScheduleId) => {
      calls.push({ operation: 'delete', applicationId, userScheduleId })
      return { id: userScheduleId, status: 'cancelled' }
    })
  }, { name: 'user-schedules' }))
  server.register(clientUserSchedulesRoutes)
  await server.ready()
  t.after(() => server.close())

  return { server, calls }
}

test('deploy-token client creates, lists, and deletes its user schedules', async (t) => {
  const applicationId = randomUUID()
  const headers = deployTokenHeaders(applicationId)
  const payload = schedulePayload()
  const { server, calls } = await buildTestServer(t)

  const createResponse = await server.inject({
    method: 'POST',
    url: '/user-schedules',
    headers,
    payload
  })
  assert.equal(createResponse.statusCode, 200, createResponse.body)
  assert.deepEqual(createResponse.json(), { id: 'user-schedule-id' })

  const listResponse = await server.inject({
    method: 'GET',
    url: '/user-schedules',
    headers
  })
  assert.equal(listResponse.statusCode, 200, listResponse.body)
  assert.equal(listResponse.json()[0].id, 'user-schedule-id')

  const deleteResponse = await server.inject({
    method: 'DELETE',
    url: '/user-schedules/user-schedule-id',
    headers
  })
  assert.equal(deleteResponse.statusCode, 200, deleteResponse.body)
  assert.deepEqual(deleteResponse.json(), {
    id: 'user-schedule-id',
    status: 'cancelled'
  })

  assert.deepEqual(calls, [
    { operation: 'create', applicationId, input: payload },
    { operation: 'list', applicationId },
    {
      operation: 'delete',
      applicationId,
      userScheduleId: 'user-schedule-id'
    }
  ])
})

test('client user schedule routes require a deploy-token principal', async (t) => {
  const { server, calls } = await buildTestServer(t)
  const requests = [
    { method: 'GET', url: '/user-schedules' },
    { method: 'POST', url: '/user-schedules', payload: schedulePayload() },
    { method: 'DELETE', url: '/user-schedules/user-schedule-id' }
  ]

  for (const request of requests) {
    const response = await server.inject(request)
    assert.equal(response.statusCode, 401)
    assert.equal(
      response.json().code,
      'PLT_SCALER_CLIENT_USER_SCHEDULE_AUTH_REQUIRED'
    )
  }
  assert.deepEqual(calls, [])
})
