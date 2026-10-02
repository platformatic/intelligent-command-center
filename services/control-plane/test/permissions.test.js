'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const permissions = require('../../../lib/permissions')
const { applicationFilter } = require('../../../lib/permissions-plugin')
const {
  startControlPlane,
  generateGeneration,
  generateApplicationConfig,
  generateApplicationState,
  generateDeployment,
  generateInstance
} = require('./helper')

const APP_A = randomUUID()
const APP_B = randomUUID()
const APP_ARCHIVED = randomUUID()

const viewer = { id: 'u1', role: 'user', grants: { all: null, apps: { [APP_A]: 'viewer' } } }
const admin = { id: 'u2', role: 'user', grants: { all: null, apps: { [APP_A]: 'admin' } } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }
const allViewer = { id: 'u4', role: 'user', grants: { all: 'viewer', apps: {} } }
const allAdmin = { id: 'u5', role: 'user', grants: { all: 'admin', apps: {} } }
const tokenA = { type: 'deploy-token', id: 't1', name: 'ci', applicationId: APP_A }

function as (user) {
  return { 'x-user': JSON.stringify(user) }
}

function ids (rows) {
  return rows.map((row) => row.id).sort()
}

async function start (t) {
  const stateA = generateApplicationState(APP_A)
  const stateB = generateApplicationState(APP_B)
  const deploymentA = generateDeployment(APP_A, stateA.id)
  const deploymentB = generateDeployment(APP_B, stateB.id)
  const app = await startControlPlane(t, {
    applications: [
      { id: APP_A, name: 'app-a' },
      { id: APP_B, name: 'app-b' }
    ],
    applicationsConfigs: [generateApplicationConfig(APP_A), generateApplicationConfig(APP_B)],
    applicationStates: [stateA, stateB],
    deployments: [deploymentA, deploymentB],
    instances: [
      generateInstance(APP_A, deploymentA.id, 'pod-a'),
      generateInstance(APP_B, deploymentB.id, 'pod-b')
    ]
  })
  const { db, sql } = app.platformatic
  await db.query(sql`
    INSERT INTO applications (id, name, deleted, deleted_at)
    VALUES (${APP_ARCHIVED}, 'app-archived', true, CURRENT_TIMESTAMP)
  `)
  return { app, deploymentA, deploymentB }
}

test('generated application reads are filtered by grants', async (t) => {
  const { app } = await start(t)

  const internal = await app.inject({ url: '/applications/' })
  assert.strictEqual(internal.statusCode, 200)
  assert.deepStrictEqual(ids(internal.json()), [APP_A, APP_B, APP_ARCHIVED].sort())

  // lib/application-guard.js lookup: no x-user, archived rows included.
  const guard = await app.inject({ url: `/applications/?where.id.eq=${APP_ARCHIVED}` })
  assert.deepStrictEqual(ids(guard.json()), [APP_ARCHIVED])

  for (const user of [viewer, admin, tokenA]) {
    const res = await app.inject({ url: '/applications/?totalCount=true', headers: as(user) })
    assert.strictEqual(res.statusCode, 200)
    assert.deepStrictEqual(ids(res.json()), [APP_A])
    assert.strictEqual(res.headers['x-total-count'], '1')
  }

  const narrowed = await app.inject({ url: `/applications/?where.id.eq=${APP_B}`, headers: as(viewer) })
  assert.deepStrictEqual(narrowed.json(), [])

  const inList = await app.inject({ url: `/applications/?where.id.in=${APP_A},${APP_B}`, headers: as(viewer) })
  assert.deepStrictEqual(ids(inList.json()), [APP_A])

  const byId = await app.inject({ url: `/applications/${APP_B}`, headers: as(viewer) })
  assert.strictEqual(byId.statusCode, 404)
  const ownById = await app.inject({ url: `/applications/${APP_A}`, headers: as(viewer) })
  assert.strictEqual(ownById.statusCode, 200)

  const empty = await app.inject({ url: '/applications/?totalCount=true', headers: as(none) })
  assert.deepStrictEqual(empty.json(), [])
  assert.strictEqual(empty.headers['x-total-count'], '0')

  const all = await app.inject({ url: '/applications/', headers: as(allViewer) })
  assert.strictEqual(all.json().length, 3)
})

test('generated reads of application-scoped entities are filtered', async (t) => {
  const { app, deploymentA, deploymentB } = await start(t)

  const deployments = await app.inject({ url: '/deployments/', headers: as(viewer) })
  assert.deepStrictEqual(ids(deployments.json()), [deploymentA.id])

  const other = await app.inject({ url: `/deployments/${deploymentB.id}`, headers: as(viewer) })
  assert.strictEqual(other.statusCode, 404)

  const reverseOwn = await app.inject({ url: `/applications/${APP_A}/deploymentApplicationId`, headers: as(viewer) })
  assert.deepStrictEqual(ids(reverseOwn.json()), [deploymentA.id])
  // The parent lookup goes through the application hook, so a hidden parent is a 404.
  const reverseOther = await app.inject({ url: `/applications/${APP_B}/deploymentApplicationId`, headers: as(viewer) })
  assert.strictEqual(reverseOther.statusCode, 404)
  const reverseStates = await app.inject({ url: `/applications/${APP_B}/applicationStates`, headers: as(viewer) })
  assert.strictEqual(reverseStates.statusCode, 404)

  // Relationship to the parent application goes through the application hook.
  const parent = await app.inject({ url: `/deployments/${deploymentA.id}/application`, headers: as(viewer) })
  assert.strictEqual(parent.statusCode, 200)

  const instances = await app.inject({ url: `/instances?where.applicationId.eq=${APP_B}`, headers: as(viewer) })
  assert.deepStrictEqual(instances.json(), [])
  const ownInstances = await app.inject({ url: `/instances?where.applicationId.eq=${APP_A}`, headers: as(viewer) })
  assert.strictEqual(ownInstances.json().length, 1)

  const states = await app.inject({ url: '/applicationStates/?totalCount=true', headers: as(none) })
  assert.deepStrictEqual(states.json(), [])
  assert.strictEqual(states.headers['x-total-count'], '0')

  const tokenDeployments = await app.inject({ url: '/deployments/', headers: as(tokenA) })
  assert.deepStrictEqual(ids(tokenDeployments.json()), [deploymentA.id])

  const internal = await app.inject({ url: '/deployments/' })
  assert.strictEqual(internal.json().length, 2)
})

test('global entities are only listed for principals that see every application', async (t) => {
  const { app } = await start(t)
  const generation = generateGeneration(1)
  await app.platformatic.entities.generation.insert({ inputs: [generation] })
  await app.platformatic.entities.graph.insert({
    inputs: [{ generationId: generation.id, graph: { applications: [], links: [] } }]
  })

  const hidden = await app.inject({ url: '/graphs/', headers: as(admin) })
  assert.deepStrictEqual(hidden.json(), [])
  const visible = await app.inject({ url: '/graphs/', headers: as(allViewer) })
  assert.strictEqual(visible.json().length, 1)
  const internal = await app.inject({ url: '/graphs/' })
  assert.strictEqual(internal.json().length, 1)
})

test('generated REST and GraphQL mutations are not exposed', async (t) => {
  const { app, deploymentA } = await start(t)

  const writes = [
    ['POST', '/applications', { name: 'x' }],
    ['PUT', '/applications', { name: 'x' }],
    ['PUT', `/applications/${APP_A}`, { name: 'x' }],
    ['DELETE', `/applications/${APP_A}`],
    ['POST', '/deployments', { applicationId: APP_A }],
    ['PUT', `/deployments/${deploymentA.id}`, { namespace: 'x' }],
    ['DELETE', `/deployments/${deploymentA.id}`],
    ['POST', '/deployTokens', { applicationId: APP_A, name: 'x', tokenHash: 'x' }],
    ['PUT', '/skewProtectionPolicies', { enabled: false }],
    ['DELETE', `/instances/${randomUUID()}`],
    ['POST', '/graphql', { query: '{ __typename }' }]
  ]
  for (const [method, url, body] of writes) {
    const res = await app.inject({ method, url, headers: as(allAdmin), body })
    assert.strictEqual(res.statusCode, 404, `${method} ${url}`)
  }

  const rows = await app.platformatic.entities.application.find({ where: { id: { eq: APP_A } } })
  assert.strictEqual(rows.length, 1)
})

test('entity write hooks check the application of a request user', async (t) => {
  const { app, deploymentA, deploymentB } = await start(t)
  const { entities } = app.platformatic

  function ctxFor (user) {
    const req = {
      user,
      assertCan (permission, applicationId) {
        if (!permissions.can(user, permission, applicationId)) {
          const err = new Error('denied')
          err.statusCode = 403
          throw err
        }
      },
      allowedApplicationIds () { return permissions.allowedApplicationIds(user) },
      applicationFilter (where, field) { return applicationFilter(permissions.allowedApplicationIds(user), where, field) }
    }
    return { reply: { request: req } }
  }

  await assert.rejects(entities.deployment.save({ ctx: ctxFor(viewer), input: { id: deploymentA.id, namespace: 'x' } }), { statusCode: 403 })
  await assert.rejects(entities.deployment.save({ ctx: ctxFor(admin), input: { id: deploymentB.id, namespace: 'x' } }), { statusCode: 403 })
  // Moving a row into a granted application still needs write on its current one.
  await assert.rejects(entities.deployment.save({ ctx: ctxFor(admin), input: { id: deploymentB.id, applicationId: APP_A } }), { statusCode: 403 })
  await assert.rejects(entities.deployment.delete({ ctx: ctxFor(admin), where: { applicationId: { in: [APP_A, APP_B] } } }), { statusCode: 403 })
  await assert.rejects(entities.deployment.updateMany({ ctx: ctxFor(admin), where: {}, input: { namespace: 'x' } }), { statusCode: 403 })
  await assert.rejects(entities.application.save({ ctx: ctxFor(admin), input: { name: 'new' } }), { statusCode: 403 })
  await assert.rejects(entities.graph.insert({ ctx: ctxFor(allAdmin), inputs: [{ generationId: randomUUID(), graph: {} }] }), { statusCode: 403 })

  const saved = await entities.deployment.save({ ctx: ctxFor(admin), input: { id: deploymentA.id, namespace: 'granted' } })
  assert.strictEqual(saved.namespace, 'granted')
  const updated = await entities.application.save({ ctx: ctxFor(admin), input: { id: APP_A, name: 'app-a-renamed' } })
  assert.strictEqual(updated.name, 'app-a-renamed')
})

test('archive and restore need app:write, create needs app:create', async (t) => {
  const { app } = await start(t)

  for (const user of [viewer, none]) {
    const res = await app.inject({ method: 'POST', url: `/applications/${APP_A}/archive`, headers: as(user) })
    assert.strictEqual(res.statusCode, 403)
    assert.strictEqual(res.json().code, 'PLT_ICC_PERMISSION_DENIED')
  }
  const otherApp = await app.inject({ method: 'POST', url: `/applications/${APP_B}/archive`, headers: as(admin) })
  assert.strictEqual(otherApp.statusCode, 403)

  const archived = await app.inject({ method: 'POST', url: `/applications/${APP_A}/archive`, headers: as(admin) })
  assert.strictEqual(archived.statusCode, 200)

  const viewerRestore = await app.inject({ method: 'POST', url: `/applications/${APP_A}/restore`, headers: as(viewer) })
  assert.strictEqual(viewerRestore.statusCode, 403)
  const restored = await app.inject({ method: 'POST', url: `/applications/${APP_A}/restore`, headers: as(admin) })
  assert.strictEqual(restored.statusCode, 200)

  for (const user of [viewer, admin, allViewer]) {
    const res = await app.inject({ method: 'POST', url: '/applications/create', headers: as(user), body: { name: 'new-app' } })
    assert.strictEqual(res.statusCode, 403)
  }
})

test('application routes check app:read and app:write on the path id', async (t) => {
  const { app } = await start(t)

  const reads = [
    `/applications/${APP_A}/resources`,
    `/applications/${APP_A}/actuation-mode`,
    `/applications/${APP_A}/versions`,
    `/applications/${APP_A}/deploy-tokens`
  ]
  for (const url of reads) {
    const own = await app.inject({ url, headers: as(viewer) })
    assert.strictEqual(own.statusCode, 200, url)
    const denied = await app.inject({ url, headers: as(none) })
    assert.strictEqual(denied.statusCode, 403, url)
  }

  const k8s = await app.inject({ url: `/applications/${APP_B}/k8s/state`, headers: as(viewer) })
  assert.strictEqual(k8s.statusCode, 403)

  const writes = [
    ['POST', `/applications/${APP_A}/resources`, { threads: 1, heap: 256, services: [] }],
    ['PUT', `/applications/${APP_A}/actuation-mode`, { mode: 'manage' }],
    ['PATCH', `/applications/${APP_A}/config`],
    ['POST', `/applications/${APP_A}/deploy-tokens`, { name: 'x' }],
    ['DELETE', `/applications/${APP_A}/deploy-tokens/${randomUUID()}`],
    ['POST', `/applications/${APP_A}/versions/v1/promote`],
    ['POST', `/applications/${APP_A}/versions/expire`, { versionLabels: ['v1'] }]
  ]
  for (const [method, url, body] of writes) {
    const res = await app.inject({ method, url, headers: as(viewer), body })
    assert.strictEqual(res.statusCode, 403, `${method} ${url}`)
  }

  const setResources = await app.inject({
    method: 'POST',
    url: `/applications/${APP_A}/resources`,
    headers: as(admin),
    body: { threads: 2, heap: 512, services: [] }
  })
  assert.strictEqual(setResources.statusCode, 200)

  const setMode = await app.inject({ method: 'PUT', url: `/applications/${APP_A}/actuation-mode`, headers: as(admin), body: { mode: 'manage' } })
  assert.strictEqual(setMode.statusCode, 200)

  const issue = await app.inject({ method: 'POST', url: `/applications/${APP_A}/deploy-tokens`, headers: as(admin), body: { name: 'ci' } })
  assert.strictEqual(issue.statusCode, 200)
})

test('GET /graph drops applications the caller cannot read', async (t) => {
  const { app } = await start(t)
  const old = generateGeneration(1)
  const latest = generateGeneration(2)
  await app.platformatic.entities.generation.insert({ inputs: [old, latest] })

  const link = (from, to) => ({
    source: { applicationId: from, serviceId: 's', telemetryId: `${from}-s` },
    target: { applicationId: to, serviceId: 's', telemetryId: `${to}-s` },
    requestsAmount: 'small',
    responseTime: 'fast'
  })
  const graph = {
    applications: [
      { id: APP_A, name: 'app-a', services: [{ id: 's', dependencies: [{ applicationId: APP_B, serviceId: 's' }] }] },
      { id: APP_B, name: 'app-b', services: [{ id: 's', dependencies: [] }] }
    ],
    links: [
      { ...link(APP_A, APP_B) },
      { ...link(null, APP_A), source: { applicationId: null, serviceId: null, telemetryId: 'X' } },
      { ...link(APP_B, APP_B) }
    ]
  }
  await app.platformatic.entities.graph.insert({ inputs: [{ generationId: old.id, graph }] })

  const res = await app.inject({ url: `/graph?generationId=${old.id}`, headers: as(viewer) })
  assert.strictEqual(res.statusCode, 200)
  const body = res.json()
  assert.deepStrictEqual(body.applications.map((a) => a.id), [APP_A])
  assert.deepStrictEqual(body.applications[0].services[0].dependencies, [])
  assert.strictEqual(body.links.length, 1)
  assert.strictEqual(body.links[0].target.applicationId, APP_A)

  const full = await app.inject({ url: `/graph?generationId=${old.id}`, headers: as(allViewer) })
  assert.strictEqual(full.json().applications.length, 2)
  assert.strictEqual(full.json().links.length, 3)

  const internal = await app.inject({ url: `/graph?generationId=${old.id}` })
  assert.strictEqual(internal.json().applications.length, 2)
})
