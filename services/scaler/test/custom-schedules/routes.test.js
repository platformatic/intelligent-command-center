'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer } = require('../helper')

const HOUR = 60 * 60 * 1000
const MS_PER_DAY = 24 * HOUR

test('POST create → 200 row; invalid input → 400 typed; cancel via suggestions route → 200', async (t) => {
  const server = await buildServer(t, {
    PLT_SCALER_ALGORITHM_VERSION: 'v2',
    PLT_SCALER_TIME_WINDOW_MINUTES: '60',
    PLT_SCALER_SCHEDULER_ENABLED: 'false'
  })
  const appId = randomUUID()
  const start = Math.floor(Date.now() / MS_PER_DAY) * MS_PER_DAY + 14 * HOUR

  const created = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/custom-schedules`,
    payload: {
      name: 'evening',
      dtstart: new Date(start).toISOString(),
      dtend: new Date(start + HOUR).toISOString(),
      rrule: 'FREQ=DAILY',
      minPods: 5
    }
  })
  assert.equal(created.statusCode, 200)
  const row = created.json()
  assert.equal(row.status, 'active')
  assert.equal(row.minPods, 5)

  const bad = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/custom-schedules`,
    payload: {
      dtstart: new Date(start + 5 * 60000).toISOString(),
      dtend: new Date(start + HOUR).toISOString(),
      minPods: 5
    }
  })
  assert.equal(bad.statusCode, 400)
  assert.equal(bad.json().code, 'PLT_SCALER_CUSTOM_SCHEDULE_INVALID_TIME')

  const cancel = await server.inject({
    method: 'POST',
    url: `/applications/${appId}/suggestions/${row.id}/cancel`
  })
  assert.equal(cancel.statusCode, 200)
  assert.equal(cancel.json().status, 'cancelled')
})
