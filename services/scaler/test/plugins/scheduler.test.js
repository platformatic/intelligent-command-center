'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildServer } = require('../helper')

test('exposes scheduler decorators', async (t) => {
  const server = await buildServer(t)
  t.after(() => server.close())
  const methods = [
    'reconcileScheduleApplication', 'reconcileSchedules', 'maintainSuggestions',
    'startScheduler', 'stopScheduler'
  ]
  for (const m of methods) {
    assert.equal(typeof server[m], 'function', m)
  }
})

test('maintenance day-gate advances only on success and retries with backoff', async (t) => {
  const server = await buildServer(t, { PLT_SCALER_SCHEDULER_ENABLED: 'false' })
  t.after(() => server.close())

  // maintainSuggestions runs whatever decorators exist; stub the first step to fail once.
  let calls = 0
  server.updateAllPredictions = async () => {
    calls++
    if (calls === 1) throw new Error('boom')
  }

  const T0 = Date.UTC(2027, 5, 15, 0, 1) // an arbitrary fixed day, 00:01
  await server.maintainSuggestions(T0) // fails → gate NOT advanced
  await server.maintainSuggestions(T0 + 1000) // inside backoff → skipped
  assert.equal(calls, 1)
  await server.maintainSuggestions(T0 + 61_000) // past the first 60s backoff → retried, succeeds
  assert.equal(calls, 2)
  await server.maintainSuggestions(T0 + 62_000) // success recorded for today → skipped
  assert.equal(calls, 2)
  await server.maintainSuggestions(T0 + 24 * 60 * 60 * 1000) // next day → runs again
  assert.equal(calls, 3)
})
