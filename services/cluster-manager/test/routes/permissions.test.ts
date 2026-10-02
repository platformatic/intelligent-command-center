import assert from 'node:assert'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { bootstrap } from '../helper.ts'

const appId = randomUUID()
const superAdmin = { id: 'u0', role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allAdmin = { id: 'u1', role: 'user', grants: { all: 'admin', apps: {} } }
const allViewer = { id: 'u4', role: 'user', grants: { all: 'viewer', apps: {} } }
const appAdmin = { id: 'u2', role: 'user', grants: { all: null, apps: { [appId]: 'admin' } } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }

function asUser (user: any) {
  return { 'x-user': JSON.stringify(user) }
}

test('PUT /recommendations/:id is a system write', async (t) => {
  const server = await bootstrap(t)

  const [recommendation] = await server.platformatic.entities.recommendation.insert({
    inputs: [{ status: 'new', data: {} }]
  })

  for (const user of [allAdmin, appAdmin, none]) {
    const res = await server.inject({
      method: 'PUT',
      url: `/recommendations/${recommendation.id}`,
      headers: asUser(user),
      body: { status: 'skipped', count: 0 }
    })
    assert.strictEqual(res.statusCode, 403, user.id)
    assert.strictEqual(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
  }

  const [unchanged] = await server.platformatic.entities.recommendation.find({
    where: { id: { eq: recommendation.id } }
  })
  assert.strictEqual(unchanged.status, 'new')

  const res = await server.inject({
    method: 'PUT',
    url: `/recommendations/${recommendation.id}`,
    headers: asUser(superAdmin),
    body: { status: 'skipped', count: 0 }
  })
  assert.strictEqual(res.statusCode, 200, res.body)
  assert.strictEqual(res.json().status, 'skipped')
})

test('cluster recommendation reads require all-Watts access', async (t) => {
  const server = await bootstrap(t)

  const [recommendation] = await server.platformatic.entities.recommendation.insert({
    inputs: [{ status: 'new', data: {} }]
  })

  for (const url of ['/recommendations', `/recommendations/${recommendation.id}`, '/recommendations/count', '/updates']) {
    for (const user of [none, appAdmin]) {
      const res = await server.inject({ method: 'GET', url, headers: asUser(user) })
      assert.strictEqual(res.statusCode, 403, `${user.id} ${url} ${res.body}`)
    }
    for (const user of [allViewer, allAdmin, superAdmin]) {
      const res = await server.inject({ method: 'GET', url, headers: asUser(user) })
      assert.strictEqual(res.statusCode, 200, `${user.id} ${url} ${res.body}`)
    }
  }
})

test('GET /updates does not start an optimization for a user without system:write', async (t) => {
  const server = await bootstrap(t)

  const res = await server.inject({ method: 'GET', url: '/updates', headers: asUser(allAdmin) })
  assert.strictEqual(res.statusCode, 200, res.body)
  assert.deepStrictEqual(res.json(), { serviceName: 'cluster-manager', updates: [] })

  const recommendations = await server.platformatic.entities.recommendation.find({})
  assert.deepStrictEqual(recommendations, [])
})

test('GET /optimize is a system write for users', async (t) => {
  const server = await bootstrap(t)

  for (const user of [allAdmin, appAdmin]) {
    const res = await server.inject({ method: 'GET', url: '/optimize', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
  }

  const recommendations = await server.platformatic.entities.recommendation.find({})
  assert.deepStrictEqual(recommendations, [])
})

test('unused generated writes and GraphQL are disabled', async (t) => {
  const server = await bootstrap(t)

  const [recommendation] = await server.platformatic.entities.recommendation.insert({
    inputs: [{ status: 'new', data: {} }]
  })

  const removed = [
    { method: 'POST', url: '/recommendations', body: { status: 'new' } },
    { method: 'PUT', url: '/recommendations', body: { status: 'expired' } },
    { method: 'DELETE', url: `/recommendations/${recommendation.id}` },
    { method: 'POST', url: '/graphql', body: { query: '{ recommendations { id } }' } }
  ]

  for (const req of removed) {
    const res = await server.inject({ ...req, headers: asUser(superAdmin) } as any)
    assert.strictEqual(res.statusCode, 404, `${req.method} ${req.url}`)
  }
})
