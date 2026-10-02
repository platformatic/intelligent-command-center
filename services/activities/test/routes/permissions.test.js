'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { startActivities } = require('../helper')

const appA = randomUUID()
const appB = randomUUID()

const superAdmin = { id: randomUUID(), role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allViewer = { id: randomUUID(), role: 'user', grants: { all: 'viewer', apps: {} } }
const viewerA = { id: randomUUID(), role: 'user', grants: { all: null, apps: { [appA]: 'viewer' } } }
const adminA = { id: randomUUID(), role: 'user', grants: { all: null, apps: { [appA]: 'admin' } } }
const none = { id: randomUUID(), role: 'user', grants: { all: null, apps: {} } }

function as (user) {
  return { 'x-user': JSON.stringify(user) }
}

function seed () {
  const userId = randomUUID()
  return [
    { userId, username: 'alice', event: 'APPLICATION_DEPLOY', applicationId: appA, objectId: appA },
    { userId, username: 'alice', event: 'APPLICATION_DEPLOY', applicationId: appB, objectId: appB },
    { userId, username: 'alice', event: 'USER_LOGIN', objectId: userId }
  ]
}

function appIds (events) {
  const ids = []
  for (const event of events) ids.push(event.applicationId)
  return ids.sort()
}

test('GET /events is filtered by the visible Watts', async (t) => {
  const server = await startActivities(t, {}, seed())

  async function list (user, query = {}) {
    const res = await server.inject({
      method: 'GET',
      url: '/events',
      headers: user ? as(user) : {},
      query: { limit: 10, offset: 0, ...query }
    })
    assert.strictEqual(res.statusCode, 200)
    return { events: res.json(), total: res.headers['x-total-count'] }
  }

  {
    const { events, total } = await list(null)
    assert.strictEqual(events.length, 3)
    assert.strictEqual(total, '3')
  }
  {
    const { events, total } = await list(superAdmin)
    assert.strictEqual(events.length, 3)
    assert.strictEqual(total, '3')
  }
  {
    // Activities without a Watt are for super-admins only.
    const { events, total } = await list(allViewer)
    assert.strictEqual(events.length, 2)
    assert.strictEqual(total, '2')
    assert.ok(events.every((e) => e.applicationId))
  }
  for (const user of [viewerA, adminA]) {
    const { events, total } = await list(user)
    assert.deepStrictEqual(appIds(events), [appA])
    assert.strictEqual(total, '1')
  }
  {
    const { events, total } = await list(viewerA, { applicationId: appB })
    assert.deepStrictEqual(events, [])
    assert.strictEqual(total, '0')
  }
  {
    const { events, total } = await list(viewerA, { applicationId: appA, search: 'alice' })
    assert.deepStrictEqual(appIds(events), [appA])
    assert.strictEqual(total, '1')
  }
  {
    const { events, total } = await list(none)
    assert.deepStrictEqual(events, [])
    assert.strictEqual(total, '0')
  }
  {
    const deployToken = { type: 'deploy-token', applicationId: appB }
    const { events } = await list(deployToken)
    assert.deepStrictEqual(appIds(events), [appB])
  }
})

test('generated activity reads are filtered by the visible Watts', async (t) => {
  const server = await startActivities(t, {}, seed())

  async function get (user, url) {
    return server.inject({ method: 'GET', url, headers: user ? as(user) : {} })
  }

  {
    const res = await get(null, '/activities')
    assert.strictEqual(res.json().length, 3)
  }
  {
    const res = await get(allViewer, '/activities')
    assert.strictEqual(res.json().length, 2)
    assert.ok(res.json().every((e) => e.applicationId))
  }
  {
    const res = await get(viewerA, '/activities')
    assert.deepStrictEqual(appIds(res.json()), [appA])
  }
  {
    const res = await get(viewerA, `/activities?where.applicationId.eq=${appB}`)
    assert.deepStrictEqual(res.json(), [])
  }
  {
    const res = await get(viewerA, '/activities?totalCount=true')
    assert.strictEqual(res.headers['x-total-count'], '1')
  }
  {
    const res = await get(none, '/activities')
    assert.deepStrictEqual(res.json(), [])
  }

  const all = (await get(null, '/activities')).json()
  const eventB = all.find((e) => e.applicationId === appB)
  const login = all.find((e) => e.applicationId === null)
  {
    const res = await get(viewerA, `/activities/${eventB.id}`)
    assert.strictEqual(res.statusCode, 404)
  }
  {
    const res = await get(viewerA, `/activities/${login.id}`)
    assert.strictEqual(res.statusCode, 404)
  }
  {
    const res = await get(superAdmin, `/activities/${login.id}`)
    assert.strictEqual(res.statusCode, 200)
  }
})

test('generated POST /activities is reserved to services', async (t) => {
  const server = await startActivities(t)
  const body = { userId: randomUUID(), username: 'x', event: 'create', applicationId: appA }

  for (const user of [adminA, allViewer, none, superAdmin]) {
    const res = await server.inject({ method: 'POST', url: '/activities', headers: as(user), body })
    assert.strictEqual(res.statusCode, 403)
  }
  {
    const res = await server.inject({ method: 'POST', url: '/activities', body })
    assert.strictEqual(res.statusCode, 200)
  }
})

test('POST /events rejects user requests, which could forge the actor', async (t) => {
  const server = await startActivities(t)
  const body = { type: 'USER_LOGIN', userId: randomUUID(), username: 'someone-else', targetId: randomUUID() }
  for (const user of [allViewer, adminA, superAdmin]) {
    const res = await server.inject({ method: 'POST', url: '/events', headers: as(user), body })
    assert.strictEqual(res.statusCode, 403)
  }
  const res = await server.inject({ method: 'GET', url: '/events', headers: as(superAdmin) })
  assert.strictEqual(res.json().length, 0)
})

test('POST /events from services is unchanged', async (t) => {
  const server = await startActivities(t)
  const res = await server.inject({
    method: 'POST',
    url: '/events',
    body: { type: 'USER_LOGIN', userId: randomUUID(), username: 'alice', targetId: randomUUID() }
  })
  assert.strictEqual(res.statusCode, 200)
})

test('GET /users is reserved to super-admins', async (t) => {
  const server = await startActivities(t, {}, seed())

  for (const user of [adminA, allViewer, viewerA]) {
    const res = await server.inject({ method: 'GET', url: '/users', headers: as(user) })
    assert.strictEqual(res.statusCode, 403)
  }
  {
    const res = await server.inject({ method: 'GET', url: '/users', headers: as(superAdmin) })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.json().length, 1)
  }
  {
    const res = await server.inject({ method: 'GET', url: '/users' })
    assert.strictEqual(res.statusCode, 200)
  }
})

test('GraphQL is disabled', async (t) => {
  const server = await startActivities(t)
  const res = await server.inject({
    method: 'POST',
    url: '/graphql',
    body: { query: '{ activities { id } }' }
  })
  assert.strictEqual(res.statusCode, 404)
})
