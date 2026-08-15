'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { startControlPlane } = require('./helper')

test('archive application - soft deletes application', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()

  // Create an application
  await app.platformatic.entities.application.insert({
    inputs: [{ id: applicationId, name: 'test-app' }],
    skipAuth: true
  })

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/archive`
  })

  assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.body)
  assert.strictEqual(body.id, applicationId)

  const { db, sql } = app.platformatic

  const archived = await db.query(sql`SELECT * FROM applications WHERE id = ${applicationId}`)
  assert.strictEqual(archived[0].deleted, true)
  assert.ok(archived[0].deleted_at)
})

test('archive application - cannot archive non-existent application', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/archive`
  })

  assert.strictEqual(response.statusCode, 404)
})

test('archive application - already archived returns success', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()
  const now = new Date().toISOString()

  const { db, sql } = app.platformatic

  await db.query(sql`
    INSERT INTO applications (id, name, deleted, deleted_at)
    VALUES (${applicationId}, 'test-app', true, ${now})
  `)

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/archive`
  })

  assert.strictEqual(response.statusCode, 200)
})

test('restore application - undeletes application', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()
  const now = new Date().toISOString()

  const { db, sql } = app.platformatic

  await db.query(sql`
    INSERT INTO applications (id, name, deleted, deleted_at)
    VALUES (${applicationId}, 'test-app', true, ${now})
  `)

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/restore`
  })

  assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.body)
  assert.strictEqual(body.id, applicationId)

  const restored = await db.query(sql`SELECT * FROM applications WHERE id = ${applicationId}`)
  assert.strictEqual(restored[0].deleted, false)
  assert.strictEqual(restored[0].deleted_at, null)
})

test('restore application - cannot restore non-existent application', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/restore`
  })

  assert.strictEqual(response.statusCode, 404)
})

test('restore application - already restored returns success', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()

  await app.platformatic.entities.application.insert({
    inputs: [{ id: applicationId, name: 'test-app' }],
    skipAuth: true
  })

  const response = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/restore`
  })

  assert.strictEqual(response.statusCode, 200)
})

test('archive application - only archives specified application', async (t) => {
  const app = await startControlPlane(t)
  const appId1 = randomUUID()
  const appId2 = randomUUID()

  await app.platformatic.entities.application.insert({
    inputs: [
      { id: appId1, name: 'app1' },
      { id: appId2, name: 'app2' }
    ],
    skipAuth: true
  })

  await app.inject({
    method: 'POST',
    url: `/applications/${appId1}/archive`
  })

  const { db, sql } = app.platformatic

  const app1 = await db.query(sql`SELECT deleted FROM applications WHERE id = ${appId1}`)
  assert.strictEqual(app1[0].deleted, true)

  const app2 = await db.query(sql`SELECT deleted FROM applications WHERE id = ${appId2}`)
  assert.strictEqual(app2[0].deleted, false)
})

test('archive and restore cycle - can archive and restore application', async (t) => {
  const app = await startControlPlane(t)
  const applicationId = randomUUID()

  await app.platformatic.entities.application.insert({
    inputs: [{ id: applicationId, name: 'test-app' }],
    skipAuth: true
  })

  // Archive
  const archiveResponse = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/archive`
  })
  assert.strictEqual(archiveResponse.statusCode, 200)

  // Verify archived
  let result = await app.platformatic.db.query(
    app.platformatic.sql`SELECT deleted FROM applications WHERE id = ${applicationId}`
  )
  assert.strictEqual(result[0].deleted, true)

  // Restore
  const restoreResponse = await app.inject({
    method: 'POST',
    url: `/applications/${applicationId}/restore`
  })
  assert.strictEqual(restoreResponse.statusCode, 200)

  // Verify restored
  result = await app.platformatic.db.query(
    app.platformatic.sql`SELECT deleted FROM applications WHERE id = ${applicationId}`
  )
  assert.strictEqual(result[0].deleted, false)
})
