'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const { startCompliance } = require('../helper')

const appId = randomUUID()
const otherAppId = randomUUID()

const viewer = { id: 'u1', role: 'user', grants: { all: null, apps: { [appId]: 'viewer' } } }
const admin = { id: 'u2', role: 'user', grants: { all: 'admin', apps: {} } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }
const superAdmin = { id: 'u4', role: 'super-admin', grants: { all: null, apps: {} } }

function asUser (user) {
  return { 'x-user': JSON.stringify(user) }
}

// Starts compliance with the generated REST routes configured as in
// platformatic.json.
async function startWithOpenAPI (t, rulesData) {
  const config = JSON.parse(await readFile(join(__dirname, '..', '..', 'platformatic.json'), 'utf8'))
  return startCompliance(t, {}, rulesData, { openapi: config.db.openapi, graphql: config.db.graphql })
}

async function seedReports (server) {
  const { report } = server.platformatic.entities
  await report.save({ input: { applicationId: appId, result: true, ruleSet: [] } })
  await report.save({ input: { applicationId: otherAppId, result: false, ruleSet: [] } })
}

test('generated report reads are filtered by application', async (t) => {
  const server = await startWithOpenAPI(t)
  await seedReports(server)

  let res = await server.inject({ method: 'GET', url: '/reports/?totalCount=true', headers: asUser(viewer) })
  assert.equal(res.statusCode, 200, res.body)
  let reports = res.json()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].applicationId, appId)
  assert.equal(res.headers['x-total-count'], '1')

  res = await server.inject({
    method: 'GET',
    url: `/reports/?where.applicationId.eq=${otherAppId}`,
    headers: asUser(viewer)
  })
  assert.equal(res.statusCode, 200, res.body)
  assert.deepEqual(res.json(), [])

  res = await server.inject({ method: 'GET', url: '/reports/', headers: asUser(none) })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), [])

  res = await server.inject({ method: 'GET', url: '/reports/', headers: asUser(admin) })
  assert.equal(res.json().length, 2)

  res = await server.inject({ method: 'GET', url: '/reports/' })
  reports = res.json()
  assert.equal(reports.length, 2)

  const other = reports.find((r) => r.applicationId === otherAppId)
  res = await server.inject({ method: 'GET', url: `/reports/${other.id}`, headers: asUser(viewer) })
  assert.equal(res.statusCode, 404)

  const own = reports.find((r) => r.applicationId === appId)
  res = await server.inject({ method: 'GET', url: `/reports/${own.id}`, headers: asUser(viewer) })
  assert.equal(res.statusCode, 200)
})

test('generated writes and rule config routes are not exposed', async (t) => {
  const server = await startWithOpenAPI(t)
  await seedReports(server)
  const [report] = await server.platformatic.entities.report.find()
  const id = randomUUID()

  const requests = [
    { method: 'POST', url: '/reports/', body: { applicationId: appId, result: true } },
    { method: 'PUT', url: '/reports/', body: { result: true } },
    { method: 'PUT', url: `/reports/${report.id}`, body: { result: false } },
    { method: 'DELETE', url: `/reports/${report.id}` },
    { method: 'PUT', url: '/rules/', body: { name: 'x' } },
    { method: 'PUT', url: `/rules/${id}`, body: { name: 'x' } },
    { method: 'DELETE', url: `/rules/${id}` },
    { method: 'GET', url: `/rules/${id}/ruleConfigs` },
    { method: 'GET', url: '/ruleConfigs/' },
    { method: 'POST', url: '/ruleConfigs/', body: {} },
    { method: 'PUT', url: '/ruleConfigs/', body: {} },
    { method: 'GET', url: `/ruleConfigs/${id}` },
    { method: 'PUT', url: `/ruleConfigs/${id}`, body: {} },
    { method: 'DELETE', url: `/ruleConfigs/${id}` },
    { method: 'GET', url: `/ruleConfigs/${id}/rule` },
    { method: 'GET', url: '/metadata/' },
    { method: 'PUT', url: '/metadata/', body: {} },
    { method: 'GET', url: `/metadata/${id}` },
    { method: 'PUT', url: `/metadata/${id}`, body: {} },
    { method: 'DELETE', url: `/metadata/${id}` },
    { method: 'POST', url: '/graphql', body: { query: '{ reports { id } }' } }
  ]
  for (const req of requests) {
    const res = await server.inject({ ...req, headers: asUser(superAdmin) })
    assert.equal(res.statusCode, 404, `${req.method} ${req.url}`)
  }

  const reports = await server.platformatic.entities.report.find()
  assert.equal(reports.length, 2)
})

test('POST /rules/:name needs system:write', async (t) => {
  const server = await startCompliance(t)
  const req = {
    method: 'POST',
    url: '/rules/application-has-name',
    body: { applicationId: appId, options: { minLength: 1 } }
  }

  for (const user of [viewer, admin, none]) {
    const res = await server.inject({ ...req, headers: asUser(user) })
    assert.equal(res.statusCode, 403)
    assert.equal(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
  }
  assert.equal((await server.platformatic.entities.ruleConfig.find()).length, 0)

  let res = await server.inject({ ...req, headers: asUser(superAdmin) })
  assert.equal(res.statusCode, 200, res.body)

  // control-plane calls it without a user when an application is created.
  res = await server.inject({ ...req, body: { applicationId: otherAppId } })
  assert.equal(res.statusCode, 200, res.body)
})

test('GET /rules hides configs of applications the user cannot read', async (t) => {
  const server = await startCompliance(t, {}, [
    { name: 'application-has-name', enabled: true },
    { name: 'application-has-name', enabled: true, options: { applicationId: appId, minLength: 1 } },
    { name: 'application-has-name', enabled: true, options: { applicationId: otherAppId, minLength: 2 } }
  ])

  let res = await server.inject({ method: 'GET', url: '/rules', headers: asUser(viewer) })
  assert.equal(res.statusCode, 200)
  let rule = res.json()[0]
  assert.equal(rule.configs.length, 2)
  for (const config of rule.configs) {
    assert.notEqual(config.applicationId, otherAppId)
  }

  res = await server.inject({ method: 'GET', url: '/rules', headers: asUser(none) })
  assert.equal(res.statusCode, 200)
  rule = res.json()[0]
  assert.equal(rule.configs.length, 1)
  assert.equal(rule.configs[0].type, 'global')

  res = await server.inject({ method: 'GET', url: '/rules' })
  assert.equal(res.json()[0].configs.length, 3)
})
