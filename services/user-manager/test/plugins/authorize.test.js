'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const {
  getServer,
  createUser,
  createTeam,
  createUserSessionCookie,
  DEFAULT_TEAM_ID
} = require('../helper')

const APP_A = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
const APP_B = '0b8f5d3c-2e4a-4c7b-8f1d-9a6e5c4b3a21'

async function authorize (server, user, method, path) {
  const res = await server.inject({
    method: 'POST',
    url: '/authorize',
    headers: {
      'content-type': 'application/json',
      cookie: createUserSessionCookie(server, user)
    },
    body: JSON.stringify({ method, path })
  })
  return res
}

test('should throw an error if no session cookie provided', async (t) => {
  const app = await getServer(t)
  const { statusCode, body } = await app.inject({
    method: 'POST',
    url: '/authorize',
    body: JSON.stringify({
      method: 'POST',
      path: '/applications/create'
    }),
    headers: {
      'content-type': 'application/json'
    }
  })

  const output = JSON.parse(body)
  assert.equal(statusCode, 400)
  assert.deepEqual(output, {
    statusCode: 400,
    code: 'PLT_USER_MANAGER_MISSING_CREDENTIALS',
    error: 'Bad Request',
    message: 'Missing session cookie'
  })
})

async function setupPersonas (server) {
  const { db, sql } = server.platformatic
  const personas = {
    superAdmin: await createUser(server, { email: 'sa@icc.dev', role: 'super-admin' }),
    allAdmin: await createUser(server, { email: 'all-admin@icc.dev' }),
    allViewer: await createUser(server, { email: 'all-viewer@icc.dev' }),
    appAdmin: await createUser(server, { email: 'app-admin@icc.dev' }),
    appViewer: await createUser(server, { email: 'app-viewer@icc.dev' }),
    none: await createUser(server, { email: 'none@icc.dev' })
  }
  await db.query(sql`INSERT INTO team_members (team_id, user_id, role) VALUES
    (${DEFAULT_TEAM_ID}, ${personas.allAdmin.id}, 'admin'),
    (${DEFAULT_TEAM_ID}, ${personas.allViewer.id}, 'viewer')`)
  await createTeam(server, {
    name: 'team-a',
    applicationIds: [APP_A],
    members: [{ user: personas.appAdmin, role: 'admin' }, { user: personas.appViewer, role: 'viewer' }]
  })
  return personas
}

const ALL = ['superAdmin', 'allAdmin', 'allViewer', 'appAdmin', 'appViewer', 'none']

const matrix = [
  { name: 'notification settings write', method: 'PATCH', path: '/notifications/settings', allowed: ['superAdmin'] },
  { name: 'internal notification delivery', method: 'POST', path: '/notifications/internal/notifications', allowed: [] },
  { name: 'global write', method: 'POST', path: '/user-manager/users/invitations', allowed: ['superAdmin'] },
  { name: 'user role change', method: 'PUT', path: `/user-manager/users/${APP_B}`, allowed: ['superAdmin'] },
  { name: 'team write', method: 'POST', path: '/user-manager/teams', allowed: ['superAdmin'] },
  { name: 'system job write', method: 'PUT', path: '/cron/icc-jobs/sync', allowed: ['superAdmin'] },
  { name: 'app write', method: 'POST', path: `/control-plane/applications/${APP_A}/deploy`, allowed: ['superAdmin', 'allAdmin', 'appAdmin'] },
  { name: 'app delete', method: 'DELETE', path: `/control-plane/applications/${APP_A}`, allowed: ['superAdmin', 'allAdmin', 'appAdmin'] },
  { name: 'other app write', method: 'POST', path: `/control-plane/applications/${APP_B}/deploy`, allowed: ['superAdmin', 'allAdmin'] },
  { name: 'app read', method: 'GET', path: `/control-plane/applications/${APP_A}?fields=id`, allowed: ['superAdmin', 'allAdmin', 'allViewer', 'appAdmin', 'appViewer'] },
  { name: 'other app read', method: 'GET', path: `/metrics/kubernetes/apps/${APP_B}`, allowed: ['superAdmin', 'allAdmin', 'allViewer'] },
  { name: 'mutating GET, service-checked', method: 'GET', path: '/cron/jobs/1234/run', allowed: ALL },
  { name: 'job create keeps the interim rule', method: 'POST', path: '/cron/jobs', allowed: ['superAdmin', 'allAdmin'] },
  { name: 'job edit keeps the interim rule', method: 'PUT', path: '/cron/jobs/1234', allowed: ['superAdmin', 'allAdmin'] },
  { name: 'mutating GET', method: 'GET', path: '/risk-cold-storage/sync', allowed: ['superAdmin'] },
  { name: 'list', method: 'GET', path: '/control-plane/applications', allowed: ALL },
  { name: 'create app', method: 'POST', path: '/control-plane/applications/create', allowed: ['superAdmin', 'allAdmin'] },
  { name: 'path-free write', method: 'POST', path: '/scaler/unchecked-write', allowed: ['superAdmin', 'allAdmin'] },
  { name: 'service-checked write', method: 'POST', path: '/api/pods/pod-1/command', allowed: ALL },
  { name: 'system GET that changes state', method: 'GET', path: '/cluster-manager/optimize', allowed: ['superAdmin'] },
  { name: 'session route through the gateway', method: 'POST', path: '/user-manager/login', allowed: [] },
  { name: 'internal update publisher', method: 'POST', path: '/api/updates/icc', allowed: [] },
  { name: 'internal application update publisher', method: 'POST', path: `/api/updates/applications/${APP_A}`, allowed: [] },
  { name: 'browser update websocket', method: 'GET', path: '/api/updates/icc', allowed: ALL },
  { name: 'audit event write', method: 'POST', path: '/activities/events', allowed: [] },
  { name: 'audit event read', method: 'GET', path: '/activities/events?limit=10', allowed: ALL },
  { name: 'user list', method: 'GET', path: '/user-manager/users', allowed: ALL },
  { name: 'internal grants route', method: 'GET', path: `/user-manager/internal/grants/${APP_A}`, allowed: [] }
]

test('authorization matrix', async (t) => {
  const server = await getServer(t)
  const personas = await setupPersonas(server)

  for (const row of matrix) {
    for (const persona of ALL) {
      const res = await authorize(server, personas[persona], row.method, row.path)
      assert.equal(res.statusCode, 200)
      const expected = row.allowed.includes(persona)
      assert.equal(
        res.json().authorized,
        expected,
        `${row.name}: ${persona} ${row.method} ${row.path} should be ${expected ? 'allowed' : 'denied'}`
      )
    }
  }
})

test('authorize returns the principal with grants', async (t) => {
  const server = await getServer(t)
  const personas = await setupPersonas(server)

  const res = await authorize(server, personas.appViewer, 'GET', '/control-plane/applications')
  assert.deepEqual(res.json().user, {
    id: personas.appViewer.id,
    email: 'app-viewer@icc.dev',
    username: 'app-viewer',
    role: 'user',
    grants: { all: null, apps: { [APP_A]: 'viewer' } }
  })

  const sa = await authorize(server, personas.superAdmin, 'GET', '/control-plane/applications')
  assert.deepEqual(sa.json().user.grants, { all: 'admin', apps: {} })
})

test('a role change is visible on the next request without a new cookie', async (t) => {
  const server = await getServer(t)
  const personas = await setupPersonas(server)
  const path = '/user-manager/teams'

  assert.equal((await authorize(server, personas.none, 'POST', path)).json().authorized, false)

  await server.platformatic.entities.user.save({ input: { id: personas.none.id, role: 'super-admin' } })
  assert.equal((await authorize(server, personas.none, 'POST', path)).json().authorized, true)
})

test('a team change is visible on the next request', async (t) => {
  const server = await getServer(t)
  const personas = await setupPersonas(server)
  const path = `/control-plane/applications/${APP_B}/deploy`

  assert.equal((await authorize(server, personas.none, 'POST', path)).json().authorized, false)
  await createTeam(server, { name: 'team-b', applicationIds: [APP_B], members: [{ user: personas.none, role: 'admin' }] })
  assert.equal((await authorize(server, personas.none, 'POST', path)).json().authorized, true)
})

test('a removed user gets 401', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'gone@icc.dev' })
  const cookie = createUserSessionCookie(server, user)
  await server.platformatic.entities.user.delete({ where: { id: { eq: user.id } } })

  const res = await server.inject({
    method: 'POST',
    url: '/authorize',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ method: 'GET', path: '/control-plane/applications' })
  })
  assert.equal(res.statusCode, 401)
})
