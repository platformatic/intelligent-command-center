'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { getServer, createUser, createTeam, xUser, superAdminPrincipal } = require('../helper')
const { setup, APP_A } = require('./teams-fixture')

test('the members of a team are super-admin only', async (t) => {
  const { admin, view, team } = await setup(t)

  for (const call of [admin, view]) {
    assert.equal((await call('GET', `/teams/${team.id}/members`)).statusCode, 403)
    assert.equal((await call('POST', `/teams/${team.id}/members`, { userId: team.id, role: 'viewer' })).statusCode, 403)
  }
})

test('team list shows only the caller teams unless super-admin', async (t) => {
  const { server, sa, view, team } = await setup(t)
  await createTeam(server, { name: 'other' })

  const all = (await sa('GET', '/teams')).json()
  assert.deepEqual(all.map((t) => t.name), ['billing', 'Default', 'other'])

  const mine = (await view('GET', '/teams')).json()
  assert.equal(mine.length, 1)
  assert.equal(mine[0].id, team.id)
  assert.equal(mine[0].role, 'viewer')
  assert.equal(mine[0].membersCount, 2)
  assert.equal(mine[0].applicationsCount, 1)

  assert.equal((await view('GET', `/teams/${team.id}`)).statusCode, 200)
  const other = all.find((t) => t.name === 'other')
  assert.equal((await view('GET', `/teams/${other.id}`)).statusCode, 404)
})

test('membership changes update grants and emit events', async (t) => {
  const { server, sa, team, users, mocks } = await setup(t)
  const newcomer = await createUser(server, { email: 'new@icc.dev' })

  const added = await sa('POST', `/teams/${team.id}/members`, { userId: newcomer.id, role: 'viewer' })
  assert.equal(added.statusCode, 200)
  assert.equal(added.json().email, 'new@icc.dev')
  assert.deepEqual(await server.getGrants(newcomer), { all: null, apps: { [APP_A]: 'viewer' } })

  const changed = await sa('PUT', `/teams/${team.id}/members/${newcomer.id}`, { role: 'admin' })
  assert.equal(changed.json().role, 'admin')
  assert.deepEqual(await server.getGrants(newcomer), { all: null, apps: { [APP_A]: 'admin' } })

  const members = (await sa('GET', `/teams/${team.id}/members`)).json()
  assert.deepEqual(members.map((m) => [m.email, m.role]).sort(), [
    ['new@icc.dev', 'admin'],
    ['team-admin@icc.dev', 'admin'],
    ['viewer@icc.dev', 'viewer']
  ])

  assert.equal((await sa('DELETE', `/teams/${team.id}/members/${newcomer.id}`)).statusCode, 200)
  assert.deepEqual(await server.getGrants(newcomer), { all: null, apps: {} })
  assert.equal((await sa('DELETE', `/teams/${team.id}/members/${newcomer.id}`)).statusCode, 404)

  assert.equal((await sa('POST', `/teams/${team.id}/members`, { userId: users.viewer.id, role: 'owner' })).statusCode, 400)

  assert.deepEqual(mocks.events.map((e) => e.type), [
    'TEAM_MEMBER_ADD',
    'TEAM_MEMBER_ROLE_CHANGE',
    'TEAM_MEMBER_REMOVE'
  ])
})

test('user grants lookup: self or super-admin', async (t) => {
  const { sa, view, users, server } = await setup(t)
  await createTeam(server, { name: 'all-viewers', allApplications: true, members: [{ user: users.viewer, role: 'viewer' }] })

  const own = await view('GET', `/users/${users.viewer.id}/grants`)
  assert.equal(own.statusCode, 200)
  const body = own.json()
  assert.deepEqual(body.grants, { all: 'viewer', apps: { [APP_A]: 'viewer' } })
  assert.deepEqual(body.sources.all, ['all-viewers'])
  assert.deepEqual(body.teams.map((t) => [t.name, t.role, t.allApplications]), [
    ['all-viewers', 'viewer', true],
    ['billing', 'viewer', false]
  ])

  assert.equal((await view('GET', `/users/${users.teamAdmin.id}/grants`)).statusCode, 403)
  const other = await sa('GET', `/users/${users.teamAdmin.id}/grants`)
  assert.deepEqual(other.json().grants, { all: null, apps: { [APP_A]: 'admin' } })
  assert.deepEqual(other.json().sources.apps, { [APP_A]: ['billing'] })
})

test('grants summary is super-admin only and has every Users table field', async (t) => {
  const { sa, view, server, users } = await setup(t)
  await createTeam(server, {
    name: 'all-viewers',
    allApplications: true,
    members: [{ user: users.teamAdmin, role: 'viewer' }]
  })

  assert.equal((await view('GET', '/users/grants-summary')).statusCode, 403)

  const res = await sa('GET', '/users/grants-summary')
  assert.equal(res.statusCode, 200)
  const byEmail = {}
  for (const row of res.json()) byEmail[row.email] = row

  const admin = byEmail['team-admin@icc.dev']
  assert.deepEqual(Object.keys(admin).sort(), [
    'all', 'appAdminCount', 'appViewerCount', 'email', 'id', 'invitation', 'joined', 'role', 'teamsCount', 'username'
  ])
  assert.equal(admin.teamsCount, 2)
  assert.equal(admin.all, 'viewer')
  assert.equal(admin.appAdminCount, 1)
  assert.equal(admin.appViewerCount, 0)

  assert.equal(byEmail['viewer@icc.dev'].all, null)
  assert.equal(byEmail['viewer@icc.dev'].appViewerCount, 1)
  assert.equal(byEmail['sa@icc.dev'].all, 'admin')
  assert.equal(byEmail['sa@icc.dev'].role, 'super-admin')
})

test('invitations normalize email and never duplicate users or memberships', async (t) => {
  const { server, sa, team, sent } = await setup(t, { emails: true })

  const first = await sa('POST', `/teams/${team.id}/invitations`, { email: ' Alice@Example.com ', role: 'viewer' })
  assert.equal(first.statusCode, 200)
  assert.deepEqual({ ...first.json(), userId: undefined }, {
    email: 'alice@example.com',
    userId: undefined,
    userCreated: true,
    joined: false,
    membership: 'created',
    delivery: 'sent',
    error: null
  })

  const again = await sa('POST', `/teams/${team.id}/invitations`, { email: 'ALICE@example.com', role: 'admin' })
  assert.equal(again.json().userCreated, false)
  assert.equal(again.json().userId, first.json().userId)
  assert.equal(again.json().membership, 'updated')
  assert.equal(again.json().delivery, 'sent')

  const users = await server.platformatic.entities.user.find({ where: { email: { eq: 'alice@example.com' } } })
  assert.equal(users.length, 1)
  assert.deepEqual(sent, ['alice@example.com'])
  assert.deepEqual(await server.getGrants(users[0]), { all: null, apps: { [APP_A]: 'admin' } })

  assert.equal((await sa('POST', '/users/invitations', { email: 'not-an-email' })).statusCode, 400)
})

test('concurrent invitations create one user, one membership and one email', async (t) => {
  const { server, sa, team, sent } = await setup(t, { emails: true })
  let release
  const gate = new Promise((resolve) => { release = resolve })
  server.setInviteEmailSender(async (email) => {
    await gate
    sent.push(email)
    return { success: true }
  })

  const calls = []
  for (let i = 0; i < 5; i++) {
    const email = i % 2 === 0 ? 'bob@example.com' : 'BOB@example.com'
    calls.push(sa('POST', `/teams/${team.id}/invitations`, { email, role: 'viewer' }))
  }
  setTimeout(release, 50)
  const results = await Promise.all(calls)
  for (const res of results) assert.equal(res.statusCode, 200)

  const { db, sql } = server.platformatic
  const [{ users }] = await db.query(sql`SELECT count(*)::int AS users FROM users WHERE email = 'bob@example.com'`)
  const [{ memberships }] = await db.query(sql`
    SELECT count(*)::int AS memberships FROM team_members m JOIN users u ON u.id = m.user_id
    WHERE u.email = 'bob@example.com'`)
  assert.equal(users, 1)
  assert.equal(memberships, 1)
  assert.deepEqual(sent, ['bob@example.com'])
  assert.equal(results.filter((r) => r.json().userCreated).length, 1)
})

test('no email when the membership transaction fails', async (t) => {
  const { server, sa, team, sent } = await setup(t, { emails: true })
  const original = server.teams.upsertMembership
  server.teams.upsertMembership = async () => { throw new Error('boom') }
  t.after(() => { server.teams.upsertMembership = original })

  const res = await sa('POST', `/teams/${team.id}/invitations`, { email: 'carol@example.com', role: 'viewer' })
  assert.equal(res.statusCode, 500)
  assert.deepEqual(sent, [])
  const users = await server.platformatic.entities.user.find({ where: { email: { eq: 'carol@example.com' } } })
  assert.equal(users.length, 0)
})

test('a joined user gets the membership without another email', async (t) => {
  const { server, sa, team, sent } = await setup(t, { emails: true })
  const joined = await createUser(server, { email: 'dave@example.com', joined: true })

  const res = await sa('POST', `/teams/${team.id}/invitations`, { email: 'Dave@example.com', role: 'admin' })
  assert.equal(res.json().userId, joined.id)
  assert.equal(res.json().membership, 'created')
  assert.equal(res.json().delivery, 'skipped')
  assert.deepEqual(sent, [])
})

test('failed delivery is reported and can be retried', async (t) => {
  const { server, sa, sent } = await setup(t, { emails: true })
  let fail = true
  server.setInviteEmailSender(async (email) => {
    if (fail) return { success: false, error: 'provider down' }
    sent.push(email)
    return { success: true }
  })

  const res = await sa('POST', '/users/invitations', { email: 'erin@example.com' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().membership, null)
  assert.equal(res.json().delivery, 'failed')
  assert.equal(res.json().error, 'provider down')

  // A repeated invitation retries the failed delivery without new rows.
  fail = false
  const retry = await sa('POST', '/users/invitations', { email: 'erin@example.com' })
  assert.equal(retry.json().userCreated, false)
  assert.equal(retry.json().delivery, 'sent')
  assert.deepEqual(sent, ['erin@example.com'])

  // Once sent, an explicit resend does not repeat it.
  const resend = await sa('POST', `/users/${res.json().userId}/invitation/resend`)
  assert.equal(resend.json().delivery, 'sent')
  assert.deepEqual(sent, ['erin@example.com'])

  const { db, sql } = server.platformatic
  const [row] = await db.query(sql`SELECT status, attempts FROM invitation_deliveries WHERE user_id = ${res.json().userId}`)
  assert.deepEqual(row, { status: 'sent', attempts: 2 })
})

test('an interrupted send becomes unknown after restart and needs an explicit resend', async (t) => {
  const { server, sa, sent } = await setup(t, { emails: true })
  server.setInviteEmailSender(async () => ({ success: false, error: 'nope' }))
  const res = await sa('POST', '/users/invitations', { email: 'frank@example.com' })
  const userId = res.json().userId

  const { db, sql } = server.platformatic
  await db.query(sql`UPDATE invitation_deliveries SET status = 'sending' WHERE user_id = ${userId}`)

  // A second instance starting on the same database recovers the record.
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = 'sa@icc.dev'
  const restarted = await getServer(t)
  await restarted.ready()
  restarted.setInviteEmailSender(async (email) => {
    sent.push(email)
    return { success: true }
  })
  const [row] = await db.query(sql`SELECT status FROM invitation_deliveries WHERE user_id = ${userId}`)
  assert.equal(row.status, 'unknown')

  const summary = (await sa('GET', '/users/grants-summary')).json()
  assert.equal(summary.find((u) => u.id === userId).invitation, 'unknown')

  // A repeated invitation does not resend an unknown outcome...
  const repeat = await sa('POST', '/users/invitations', { email: 'frank@example.com' })
  assert.equal(repeat.json().delivery, 'unknown')
  assert.deepEqual(sent, [])

  // ...an explicit resend does.
  const resend = await restarted.inject({
    method: 'POST',
    url: `/users/${userId}/invitation/resend`
  })
  assert.equal(resend.json().delivery, 'sent')
  assert.deepEqual(sent, ['frank@example.com'])
})

test('invitation routes are super-admin only', async (t) => {
  const { admin, team } = await setup(t)
  assert.equal((await admin('POST', '/users/invitations', { email: 'x@example.com' })).statusCode, 403)
  assert.equal((await admin('POST', `/teams/${team.id}/invitations`, { email: 'x@example.com', role: 'viewer' })).statusCode, 403)
})

test('user and membership changes signal open browsers', async (t) => {
  const { sa, server, mocks, users, team } = await setup(t)
  const { setTimeout: sleep } = require('node:timers/promises')

  async function signals () {
    await sleep(400)
    const seen = mocks.updates.splice(0)
    for (const update of seen) {
      assert.deepEqual(update, {
        secret: process.env.PLT_ICC_SESSION_SECRET,
        topic: 'ui-updates/access',
        type: 'access-changed',
        scope: 'authenticated',
        data: {}
      })
    }
    return seen.length
  }
  await signals()

  await sa('POST', '/users/invitations', { email: 'signal@example.com' })
  assert.equal(await signals(), 1, 'invited user')

  await sa('PUT', `/teams/${team.id}/members/${users.viewer.id}`, { role: 'admin' })
  assert.equal(await signals(), 1, 'member role changed')

  await server.inject({ method: 'DELETE', url: `/users/${users.viewer.id}`, headers: { 'x-user': xUser(superAdminPrincipal(users.superAdmin)) } })
  assert.equal(await signals(), 1, 'user removed')

  await sa('GET', '/teams')
  assert.equal(await signals(), 0, 'reads send nothing')
})
