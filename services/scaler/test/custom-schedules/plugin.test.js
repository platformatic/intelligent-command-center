'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServer } = require('../helper')
const { suggestionIdentity } = require('../../lib/ids')

const HOUR = 60 * 60 * 1000
const MS_PER_DAY = 24 * HOUR
const todayMid = () => Math.floor(Date.now() / MS_PER_DAY) * MS_PER_DAY

const SERVER_ENV = {
  PLT_SCALER_ALGORITHM_VERSION: 'v2',
  PLT_SCALER_TIME_WINDOW_MINUTES: '60',
  PLT_SCALER_SCHEDULER_ENABLED: 'false'
}

async function seedCandidate (server, appId, { slotOfDay, scopeKeys, value }) {
  const { db, sql } = server.platformatic
  const identity = suggestionIdentity(appId, slotOfDay, scopeKeys)
  const details = { when: 'Every day', baseline: value, confidence: 0.9, effects: [] }
  await db.query(sql`
    INSERT INTO suggestions (identity, application_id, slot_of_day, scope_keys, status, value, details, distribution)
    VALUES (${identity}, ${appId}, ${slotOfDay}, ${scopeKeys}, 'suggested', ${value},
            ${JSON.stringify(details)}, '[]')`)
  const rows = await server.platformatic.entities.suggestion.find({
    where: { identity: { eq: identity }, status: { eq: 'suggested' } }, limit: 1
  })
  return rows[0]
}

const selectSlots = async (server, appId) => {
  const { db, sql } = server.platformatic
  const res = await db.query(sql`
    SELECT slot_start, value, unclamped_value, suggestion_id, schedule_id FROM scheduled_slots
    WHERE application_id = ${appId} ORDER BY slot_start`)
  return res.rows || res
}

test('createCustomSchedule writes plan rows in the same commit, clamped', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  await server.platformatic.entities.applicationScaleConfig.save({
    input: { applicationId: appId, minPods: 1, maxPods: 8 }
  })
  const start = todayMid() + 14 * HOUR
  const row = await server.createCustomSchedule(appId, {
    name: 'ramp',
    dtstart: new Date(start).toISOString(),
    dtend: new Date(start + 2 * HOUR).toISOString(),
    rrule: 'FREQ=DAILY',
    minPods: 12
  })
  assert.equal(row.status, 'active')
  const slots = await selectSlots(server, appId)
  assert.ok(slots.length > 0)
  assert.ok(slots.every((s) => s.value === 8 && s.unclamped_value === 12 && s.schedule_id === row.id))
  assert.ok(slots.every((s) => s.suggestion_id === null))
})

test('a schedule floor beats a suggestion floor on its slots only', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  const cand = await seedCandidate(server, appId, { slotOfDay: 15, scopeKeys: [], value: 6 })
  await server.acceptSuggestion(cand.id)
  const start = todayMid() + 14 * HOUR // covers slots 15–16
  const sched = await server.createCustomSchedule(appId, {
    dtstart: new Date(start).toISOString(),
    dtend: new Date(start + 2 * HOUR).toISOString(),
    rrule: 'FREQ=DAILY',
    minPods: 2 // LOWER than the suggestion — schedules still win
  })
  const slots = await selectSlots(server, appId)
  const covered = slots.filter((s) => [14, 15].includes(new Date(s.slot_start).getUTCHours()))
  assert.ok(covered.length > 0)
  assert.ok(covered.every((s) => s.value === 2 && s.schedule_id === sched.id && s.suggestion_id === null))
  const untouched = slots.filter((s) => ![14, 15].includes(new Date(s.slot_start).getUTCHours()))
  assert.ok(untouched.every((s) => s.suggestion_id !== null))
})

test('unified cancel flips a custom schedule and rebuilds', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  const start = todayMid() + 10 * HOUR
  const row = await server.createCustomSchedule(appId, {
    dtstart: new Date(start).toISOString(),
    dtend: new Date(start + HOUR).toISOString(),
    rrule: 'FREQ=DAILY',
    minPods: 4
  })
  await server.cancelSuggestion(row.id) // unified endpoint semantics
  const flipped = await server.platformatic.entities.customSchedule.find({
    where: { id: { eq: row.id } }, limit: 1
  })
  assert.equal(flipped[0].status, 'cancelled')
  assert.ok(flipped[0].endedAt)
  assert.equal((await selectSlots(server, appId)).length, 0)
})

test('create validates input (mid-slot start rejected, nothing written)', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  await assert.rejects(
    () => server.createCustomSchedule(appId, {
      dtstart: new Date(todayMid() + 14 * HOUR + 33 * 60000).toISOString(),
      dtend: new Date(todayMid() + 15 * HOUR).toISOString(),
      minPods: 3
    }),
    (e) => e.code === 'PLT_SCALER_CUSTOM_SCHEDULE_INVALID_TIME')
  assert.equal(await server.platformatic.entities.customSchedule.count({
    where: { applicationId: { eq: appId } }
  }), 0)
})

test('the feed merges user schedules with source tags', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  const cand = await seedCandidate(server, appId, { slotOfDay: 1, scopeKeys: [], value: 6 })
  await server.acceptSuggestion(cand.id)
  const start = todayMid() + 10 * HOUR
  await server.createCustomSchedule(appId, {
    dtstart: new Date(start).toISOString(),
    dtend: new Date(start + HOUR).toISOString(),
    rrule: 'FREQ=DAILY',
    minPods: 4
  })

  const list = await server.listSuggestions(appId)
  const user = list.find((s) => s.source === 'user')
  const algo = list.find((s) => s.source === 'algorithm')
  assert.ok(user && algo)
  assert.equal(user.value, 4)
  assert.equal(user.status, 'active')
  assert.ok(user.details.when.length > 0)
  assert.ok(user.details.title.length > 0) // name, else rendered when
})

test('details for a user schedule: generated occurrences, empty distribution', async (t) => {
  const server = await buildServer(t, SERVER_ENV)
  const appId = randomUUID()
  const start = todayMid() + 10 * HOUR
  const row = await server.createCustomSchedule(appId, {
    dtstart: new Date(start).toISOString(),
    dtend: new Date(start + HOUR).toISOString(),
    rrule: 'FREQ=DAILY',
    minPods: 4
  })
  const details = await server.getSuggestionDetails(row.id)
  assert.ok(details.occurrences.length > 0)
  assert.deepEqual(details.distribution, [])
})
