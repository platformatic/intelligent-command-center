'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { startActivities, createActivity } = require('../helper')
const { randomUUID } = require('node:crypto')

test('should create and retrieve activities', async (t) => {
  const server = await startActivities(t)

  {
    const res = await server.inject({
      method: 'GET',
      url: '/activities'
    })

    assert.strictEqual(res.statusCode, 200)
    assert.deepStrictEqual(res.json(), [])
  }

  const objectId = randomUUID()
  const userId = randomUUID()
  const username = 'testuser'
  const data = { name: 'PLT' }
  let id, createdAt
  {
    const res = await server.inject({
      method: 'POST',
      url: '/activities',
      body: {
        userId,
        username,
        objectId,
        event: 'create',
        data
      }
    })

    assert.strictEqual(res.statusCode, 200)
    const event = res.json()
    assert.strictEqual(event.id !== undefined, true)
    assert.strictEqual(event.userId, userId)
    assert.strictEqual(event.username, username)
    assert.strictEqual(event.objectId, objectId)
    assert.strictEqual(event.event, 'create')
    assert.strictEqual(event.createdAt !== undefined, true)
    id = event.id
    createdAt = event.createdAt
  }

  {
    const res = await server.inject({
      method: 'GET',
      url: '/activities'
    })

    assert.strictEqual(res.statusCode, 200)
    const events = res.json()
    assert.strictEqual(events.length, 1)
    const event = events[0]
    assert.strictEqual(event.id, id)
    assert.strictEqual(event.userId, userId)
    assert.strictEqual(event.username, username)
    assert.strictEqual(event.objectId, objectId)
    assert.strictEqual(event.event, 'create')
    assert.strictEqual(event.createdAt, createdAt)
  }
})

test('should create and delete activities', async (t) => {
  const server = await startActivities(t)

  const objectId = randomUUID()
  const userId = randomUUID()
  const username = 'testuser'
  const data = { name: 'PLT' }

  const createdRes = await server.inject({
    method: 'POST',
    url: '/activities',
    body: {
      userId,
      username,
      objectId,
      event: 'create',
      data
    }
  })
  const created = createdRes.json()
  const res = await server.inject({
    method: 'DELETE',
    url: `/activities/${created.id}`
  })

  assert.strictEqual(res.statusCode, 404)
})

test('should not delete the whole activities collection', async (t) => {
  const server = await startActivities(t)

  const res = await server.inject({
    method: 'DELETE',
    url: '/activities'
  })

  assert.strictEqual(res.statusCode, 404)
})

test('should not update activities', async (t) => {
  const server = await startActivities(t)
  const activity = await createActivity(server, {
    userId: randomUUID(),
    username: 'testuser',
    objectId: randomUUID(),
    event: 'create',
    data: { name: 'PLT' }
  })

  const res = await server.inject({
    method: 'PUT',
    url: `/activities/${activity.id}`,
    body: {
      event: 'update',
      data: { name: 'PLT2' }
    }
  })

  assert.strictEqual(res.statusCode, 404)
  // get the activity and check that it has not been updated
  const activityRes = await server.inject({
    method: 'GET',
    url: `/activities/${activity.id}`
  })

  assert.strictEqual(activityRes.statusCode, 200)
  const activityData = activityRes.json()
  assert.strictEqual(activityData.event, 'create')
  assert.strictEqual(activityData.data.name, 'PLT')
})
