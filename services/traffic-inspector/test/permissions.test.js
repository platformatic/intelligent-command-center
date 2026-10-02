'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { startTrafficInspector, generateRecommendationRoute } = require('./helper')

const appA = randomUUID()
const appB = randomUUID()

const superAdmin = { id: 'u0', role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allAdmin = { id: 'u1', role: 'user', grants: { all: 'admin', apps: {} } }
const viewerA = { id: 'u2', role: 'user', grants: { all: null, apps: { [appA]: 'viewer' } } }
const adminA = { id: 'u3', role: 'user', grants: { all: null, apps: { [appA]: 'admin' } } }
const none = { id: 'u4', role: 'user', grants: { all: null, apps: {} } }

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

// recommendationAB covers both applications, recommendationA only appA and
// recommendationB only appB.
async function setup (t) {
  const recommendationAB = { id: randomUUID(), version: 1, status: 'new' }
  const recommendationA = { id: randomUUID(), version: 2, status: 'new' }
  const recommendationB = { id: randomUUID(), version: 3, status: 'new' }

  const routeABa = generateRecommendationRoute({ recommendationId: recommendationAB.id, applicationId: appA, route: '/a/:id' })
  const routeABb = generateRecommendationRoute({ recommendationId: recommendationAB.id, applicationId: appB, route: '/b/:id' })
  const routeA = generateRecommendationRoute({ recommendationId: recommendationA.id, applicationId: appA, route: '/a2/:id' })
  const routeB = generateRecommendationRoute({ recommendationId: recommendationB.id, applicationId: appB, route: '/b2/:id' })

  const example = (applicationId) => ({
    applicationId,
    telemetryId: 'test-telemetry',
    route: '/books/:id',
    request: JSON.stringify({ url: '/books/1' }),
    response: JSON.stringify({ statusCode: 200 })
  })

  const trafficInspector = await startTrafficInspector(t, {
    domains: { domains: {} },
    recommendations: [recommendationAB, recommendationA, recommendationB],
    recommendationsRoutes: [routeABa, routeABb, routeA, routeB],
    interceptorConfigs: [
      { recommendationId: recommendationAB.id, applicationId: appA, config: JSON.stringify({ rules: [] }) },
      { recommendationId: recommendationAB.id, applicationId: appB, config: JSON.stringify({ rules: [] }) }
    ],
    routeExamples: [example(appA), example(appB)]
  })

  return {
    trafficInspector,
    recommendationAB,
    recommendationA,
    recommendationB,
    routeABa,
    routeABb,
    routeA
  }
}

function ids (rows) {
  return rows.map((r) => r.id).sort()
}

test('generated reads only return visible applications', async (t) => {
  const { trafficInspector, recommendationAB, recommendationA, recommendationB, routeABa, routeA } = await setup(t)

  const get = async (url, user) => {
    const headers = user ? asUser(user) : {}
    const res = await trafficInspector.inject({ method: 'GET', url, headers })
    assert.strictEqual(res.statusCode, 200, `${url} ${res.body}`)
    return res
  }

  let res = await get('/recommendations?totalCount=true', viewerA)
  assert.deepStrictEqual(ids(res.json()), [recommendationAB.id, recommendationA.id].sort())
  assert.strictEqual(res.headers['x-total-count'], '2')

  res = await get('/recommendations', none)
  assert.deepStrictEqual(res.json(), [])

  res = await get('/recommendations', allAdmin)
  assert.strictEqual(res.json().length, 3)

  res = await get('/recommendations')
  assert.strictEqual(res.json().length, 3)

  const hidden = await trafficInspector.inject({
    method: 'GET',
    url: `/recommendations/${recommendationB.id}`,
    headers: asUser(viewerA)
  })
  assert.strictEqual(hidden.statusCode, 404)

  res = await get('/recommendationsRoutes?totalCount=true', viewerA)
  assert.deepStrictEqual(ids(res.json()), [routeABa.id, routeA.id].sort())
  assert.strictEqual(res.headers['x-total-count'], '2')

  res = await get(`/recommendationsRoutes?where.recommendationId.eq=${recommendationAB.id}`, viewerA)
  assert.deepStrictEqual(ids(res.json()), [routeABa.id])

  res = await get(`/recommendationsRoutes?where.applicationId.eq=${appB}`, viewerA)
  assert.deepStrictEqual(res.json(), [])

  res = await get(`/recommendations/${recommendationAB.id}/recommendationsRoutes`, viewerA)
  assert.deepStrictEqual(ids(res.json()), [routeABa.id])

  res = await get('/recommendationsRoutes', none)
  assert.deepStrictEqual(res.json(), [])

  res = await get('/interceptorConfigs', viewerA)
  assert.deepStrictEqual(res.json().map((c) => c.applicationId), [appA])

  res = await get('/routeExamples', viewerA)
  assert.deepStrictEqual(res.json().map((c) => c.applicationId), [appA])

  res = await get('/routeExamples')
  assert.strictEqual(res.json().length, 2)
})

test('generated writes and GraphQL are disabled', async (t) => {
  const { trafficInspector, recommendationA, routeA } = await setup(t)

  const removed = [
    { method: 'PUT', url: '/recommendations', payload: {} },
    { method: 'PUT', url: `/recommendations/${recommendationA.id}`, payload: { status: 'skipped' } },
    { method: 'DELETE', url: `/recommendations/${recommendationA.id}` },
    { method: 'POST', url: '/recommendationsRoutes', payload: {} },
    { method: 'PUT', url: `/recommendationsRoutes/${routeA.id}`, payload: { ttl: 1 } },
    { method: 'DELETE', url: `/recommendationsRoutes/${routeA.id}` },
    { method: 'POST', url: '/interceptorConfigs', payload: {} },
    { method: 'PUT', url: '/interceptorConfigs', payload: {} },
    { method: 'DELETE', url: `/interceptorConfigs/${randomUUID()}` },
    { method: 'POST', url: '/routeExamples', payload: {} },
    { method: 'DELETE', url: `/routeExamples/${randomUUID()}` },
    { method: 'POST', url: '/graphql', payload: { query: '{ recommendations { id } }' } }
  ]

  for (const req of removed) {
    const res = await trafficInspector.inject({ ...req, headers: asUser(superAdmin) })
    assert.strictEqual(res.statusCode, 404, `${req.method} ${req.url}`)
  }
})

test('interceptor configs need app:read and app:write', async (t) => {
  const { trafficInspector, recommendationAB } = await setup(t)
  const url = (applicationId) => `/recommendations/${recommendationAB.id}/interceptor-configs/${applicationId}`

  const check = async (method, applicationId, user, expected) => {
    const headers = user ? asUser(user) : {}
    const res = await trafficInspector.inject({ method, url: url(applicationId), headers })
    assert.strictEqual(res.statusCode, expected, `${method} ${user?.id} ${res.body}`)
  }

  await check('GET', appA, viewerA, 200)
  await check('GET', appB, viewerA, 403)
  await check('GET', appA, none, 403)
  await check('GET', appB, undefined, 200)

  await check('POST', appA, viewerA, 403)
  await check('POST', appB, adminA, 403)
  await check('POST', appA, adminA, 200)
  await check('POST', appB, undefined, 200)
})

test('POST /recommendations/apply needs app:write on the query application', async (t) => {
  const { trafficInspector } = await setup(t)

  const apply = async (applicationId, user) => {
    const headers = user ? asUser(user) : {}
    return trafficInspector.inject({
      method: 'POST',
      url: '/recommendations/apply',
      query: { applicationId, saveInterceptorConfig: false },
      headers
    })
  }

  assert.strictEqual((await apply(appA, viewerA)).statusCode, 403)
  assert.strictEqual((await apply(appB, adminA)).statusCode, 403)
  assert.strictEqual((await apply(appA, none)).statusCode, 403)
  assert.strictEqual((await apply(appA, adminA)).statusCode, 200)
  assert.strictEqual((await apply(appB, undefined)).statusCode, 200)
})

test('PATCH /recommendations/:id needs app:write on every covered application', async (t) => {
  const { trafficInspector, recommendationAB, recommendationA } = await setup(t)

  const patch = (id, user) => trafficInspector.inject({
    method: 'PATCH',
    url: `/recommendations/${id}`,
    body: { status: 'skipped' },
    headers: user ? asUser(user) : {}
  })

  assert.strictEqual((await patch(recommendationAB.id, adminA)).statusCode, 403)
  assert.strictEqual((await patch(recommendationA.id, viewerA)).statusCode, 403)
  assert.strictEqual((await patch(recommendationA.id, none)).statusCode, 403)

  const res = await patch(recommendationA.id, adminA)
  assert.strictEqual(res.statusCode, 200, res.body)
  assert.strictEqual(res.json().status, 'skipped')

  assert.strictEqual((await patch(recommendationAB.id, allAdmin)).statusCode, 200)
})

test('recommendation write access matches the covered Watts', async (t) => {
  const { trafficInspector, recommendationAB, recommendationA, recommendationB } = await setup(t)

  async function access (recommendation, user) {
    return trafficInspector.inject({
      method: 'GET',
      url: `/recommendations/${recommendation.id}/write-access`,
      headers: asUser(user)
    })
  }

  assert.deepStrictEqual((await access(recommendationA, adminA)).json(), { canWrite: true })
  assert.deepStrictEqual((await access(recommendationA, viewerA)).json(), { canWrite: false })
  assert.deepStrictEqual((await access(recommendationAB, adminA)).json(), { canWrite: false })
  assert.deepStrictEqual((await access(recommendationAB, allAdmin)).json(), { canWrite: true })
  assert.strictEqual((await access(recommendationB, adminA)).statusCode, 404)
  assert.strictEqual((await access(recommendationA, none)).statusCode, 404)
})

test('PATCH /recommendations/:id/routes/:routeId needs app:write on the route application', async (t) => {
  const { trafficInspector, recommendationAB, recommendationA, routeABa, routeABb } = await setup(t)

  const patch = (recommendationId, routeId, user) => trafficInspector.inject({
    method: 'PATCH',
    url: `/recommendations/${recommendationId}/routes/${routeId}`,
    body: { ttl: 42 },
    headers: user ? asUser(user) : {}
  })

  assert.strictEqual((await patch(recommendationAB.id, routeABa.id, viewerA)).statusCode, 403)
  assert.strictEqual((await patch(recommendationAB.id, routeABb.id, adminA)).statusCode, 403)
  assert.strictEqual((await patch(recommendationAB.id, routeABa.id, adminA)).statusCode, 200)
  assert.strictEqual((await patch(recommendationAB.id, routeABb.id, undefined)).statusCode, 200)

  // A route must belong to the recommendation in the path
  assert.strictEqual((await patch(recommendationA.id, routeABa.id, adminA)).statusCode, 404)
})

test('POST /recommendations needs admin rights on every application', async (t) => {
  const { trafficInspector } = await setup(t)

  for (const user of [adminA, viewerA, none]) {
    const res = await trafficInspector.inject({ method: 'POST', url: '/recommendations', headers: asUser(user) })
    assert.strictEqual(res.statusCode, 403, user.id)
  }

  for (const user of [allAdmin, superAdmin, undefined]) {
    const res = await trafficInspector.inject({
      method: 'POST',
      url: '/recommendations',
      headers: user ? asUser(user) : {}
    })
    assert.strictEqual(res.statusCode, 200, `${user?.id} ${res.body}`)
  }
})

test('POST /routes by a user needs app:write on each reported application', async (t) => {
  const { trafficInspector } = await setup(t)

  const res = await trafficInspector.inject({
    method: 'POST',
    url: '/routes',
    headers: asUser(adminA),
    body: {
      routes: [
        { applicationId: appA, serviceId: 's1', url: '/a/1', route: '/a/:id' },
        { applicationId: appB, serviceId: 's1', url: '/b/1', route: '/b/:id' }
      ]
    }
  })
  assert.strictEqual(res.statusCode, 403)
})
