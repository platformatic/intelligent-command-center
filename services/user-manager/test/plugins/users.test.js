'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const {
  getServer,
  createUserSessionCookie,
  createUser,
  createTeam,
  xUser,
  superAdminPrincipal,
  userPrincipal
} = require('../helper')

function json (body) {
  return { 'content-type': 'application/json', ...body }
}

test('should get current user with grants', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com', username: 'johndoe' })
  const appId = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
  await createTeam(server, { name: 'billing', members: [{ user, role: 'admin' }], applicationIds: [appId] })

  const res = await server.inject({
    method: 'GET',
    path: '/me',
    headers: { cookie: createUserSessionCookie(server, user) }
  })

  assert.equal(res.statusCode, 200)
  const response = res.json()
  assert.equal(response.id, user.id)
  assert.equal(response.email, 'john@doe.com')
  assert.equal(response.username, 'johndoe')
  assert.equal(response.role, 'user')
  assert.deepEqual(response.grants, { all: null, apps: { [appId]: 'admin' } })
})

test('/me returns 401 when the session user was removed', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const cookie = createUserSessionCookie(server, user)
  await server.platformatic.entities.user.delete({ where: { id: { eq: user.id } } })

  const res = await server.inject({ method: 'GET', path: '/me', headers: { cookie } })
  assert.equal(res.statusCode, 401)
})

test('should add a new user with default values', async (t) => {
  const server = await getServer(t)
  const res = await server.inject({
    method: 'POST',
    path: '/users',
    headers: json(),
    body: JSON.stringify({ email: ' John@Doe.com ' })
  })
  assert.equal(res.statusCode, 200)
  const foundUser = await server.platformatic.entities.user.find({
    where: { email: { eq: 'john@doe.com' } }
  })

  assert.equal(foundUser.length, 1)
  const theUser = foundUser[0]
  assert.equal(theUser.joined, false)
  assert.equal(theUser.externalId, null)
  assert.equal(theUser.username, null)
  assert.equal(theUser.role, 'user')
})

test('creating a user with an email differing only in case is rejected', async (t) => {
  const server = await getServer(t)
  await createUser(server, { email: 'john@doe.com' })
  const res = await server.inject({
    method: 'POST',
    path: '/users',
    headers: json(),
    body: JSON.stringify({ email: 'JOHN@doe.com' })
  })
  assert.equal(res.statusCode, 409)
})

test('only the role of a user can change', async (t) => {
  const server = await getServer(t)
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  const created = await createUser(server, { email: 'john@doe.com', joined: false, username: null })

  const res = await server.inject({
    method: 'PUT',
    path: `/users/${created.id}`,
    headers: json({ 'x-user': xUser(superAdminPrincipal(admin)) }),
    body: JSON.stringify({
      role: 'super-admin',
      email: 'another@email.com',
      username: 'foobar',
      externalId: 'fake|123456'
    })
  })

  const output = res.json()
  assert.equal(res.statusCode, 200)
  assert.equal(output.email, 'john@doe.com')
  assert.equal(output.joined, false)
  assert.equal(output.externalId, null)
  assert.equal(output.username, null)
  assert.equal(output.role, 'super-admin')
})

test('the retired admin role cannot be assigned', async (t) => {
  const server = await getServer(t)
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  const user = await createUser(server, { email: 'john@doe.com' })

  const res = await server.inject({
    method: 'PUT',
    path: `/users/${user.id}`,
    headers: json({ 'x-user': xUser(superAdminPrincipal(admin)) }),
    body: JSON.stringify({ role: 'admin' })
  })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().code, 'PLT_USER_MANAGER_INVALID_ROLE')
})

test('a regular user cannot change roles', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const other = await createUser(server, { email: 'jane@doe.com' })

  const res = await server.inject({
    method: 'PUT',
    path: `/users/${other.id}`,
    headers: json({ 'x-user': xUser(userPrincipal(user, { all: 'admin', apps: {} })) }),
    body: JSON.stringify({ role: 'super-admin' })
  })
  assert.equal(res.statusCode, 403)
})

test('a super-admin cannot demote themselves', async (t) => {
  const server = await getServer(t)
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  await createUser(server, { email: 'other@doe.com', role: 'super-admin' })

  const res = await server.inject({
    method: 'PUT',
    path: `/users/${admin.id}`,
    headers: json({ 'x-user': xUser(superAdminPrincipal(admin)) }),
    body: JSON.stringify({ role: 'user' })
  })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().code, 'PLT_USER_MANAGER_SELF_MODIFICATION')
})

test('the last super-admin cannot be demoted or removed', async (t) => {
  const server = await getServer(t)
  const last = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })

  // An internal call (no x-user) still cannot demote the last one.
  const demote = await server.inject({
    method: 'PUT',
    path: `/users/${last.id}`,
    headers: json(),
    body: JSON.stringify({ role: 'user' })
  })
  assert.equal(demote.statusCode, 400)
  assert.equal(demote.json().code, 'PLT_USER_MANAGER_LAST_SUPER_ADMIN')

  const remove = await server.inject({
    method: 'DELETE',
    path: `/users/${last.id}`
  })
  assert.equal(remove.statusCode, 400)
  assert.equal(remove.json().code, 'PLT_USER_MANAGER_LAST_SUPER_ADMIN')
})

test('a super-admin cannot remove themselves', async (t) => {
  const server = await getServer(t)
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  await createUser(server, { email: 'other@doe.com', role: 'super-admin' })

  const res = await server.inject({
    method: 'DELETE',
    path: `/users/${admin.id}`,
    headers: { 'x-user': xUser(superAdminPrincipal(admin)) }
  })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().code, 'PLT_USER_MANAGER_SELF_MODIFICATION')
})

test('a super-admin can remove another user', async (t) => {
  const server = await getServer(t)
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  const user = await createUser(server, { email: 'john@doe.com' })

  const res = await server.inject({
    method: 'DELETE',
    path: `/users/${user.id}`,
    headers: { 'x-user': xUser(superAdminPrincipal(admin)) }
  })
  assert.equal(res.statusCode, 200)
  assert.equal(await server.loadUser(user.id), null)
})

test('bulk user update is not exposed', async (t) => {
  const server = await getServer(t)
  const res = await server.inject({
    method: 'PUT',
    path: '/users?where.role.eq=user',
    headers: json(),
    body: JSON.stringify({ role: 'super-admin' })
  })
  assert.equal(res.statusCode, 404)
})

test('a regular user can read only their own account', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const other = await createUser(server, { email: 'jane@doe.com' })
  const admin = await createUser(server, { email: 'admin@doe.com', role: 'super-admin' })
  const asUser = { 'x-user': xUser(userPrincipal(user, { all: 'admin', apps: {} })) }

  const list = await server.inject({ method: 'GET', url: '/users', headers: asUser })
  assert.equal(list.statusCode, 200)
  assert.deepEqual(list.json().map((u) => u.email), ['john@doe.com'])

  const detail = await server.inject({ method: 'GET', url: `/users/${other.id}`, headers: asUser })
  assert.equal(detail.statusCode, 404)
  const own = await server.inject({ method: 'GET', url: `/users/${user.id}`, headers: asUser })
  assert.equal(own.json().email, 'john@doe.com')

  const filtered = await server.inject({ method: 'GET', url: '/users?where.email.eq=jane@doe.com', headers: asUser })
  assert.deepEqual(filtered.json(), [])

  const all = await server.inject({ method: 'GET', url: '/users', headers: { 'x-user': xUser(superAdminPrincipal(admin)) } })
  assert.equal(all.json().length, 3)
})

test('concurrent demotions cannot remove the last super-admin', async (t) => {
  const server = await getServer(t)
  const a = await createUser(server, { email: 'a@doe.com', role: 'super-admin' })
  const b = await createUser(server, { email: 'b@doe.com', role: 'super-admin' })

  const results = await Promise.all([
    server.inject({
      method: 'PUT',
      url: `/users/${b.id}`,
      headers: { 'content-type': 'application/json', 'x-user': xUser(superAdminPrincipal(a)) },
      body: JSON.stringify({ role: 'user' })
    }),
    server.inject({
      method: 'PUT',
      url: `/users/${a.id}`,
      headers: { 'content-type': 'application/json', 'x-user': xUser(superAdminPrincipal(b)) },
      body: JSON.stringify({ role: 'user' })
    })
  ])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400])

  const { db, sql } = server.platformatic
  const [{ count }] = await db.query(sql`SELECT count(*)::int AS count FROM users WHERE role = 'super-admin'`)
  assert.equal(count, 1)
})

test('concurrent removals cannot remove the last super-admin', async (t) => {
  const server = await getServer(t)
  const a = await createUser(server, { email: 'a@doe.com', role: 'super-admin' })
  const b = await createUser(server, { email: 'b@doe.com', role: 'super-admin' })

  const results = await Promise.all([
    server.inject({ method: 'DELETE', url: `/users/${b.id}`, headers: { 'x-user': xUser(superAdminPrincipal(a)) } }),
    server.inject({ method: 'DELETE', url: `/users/${a.id}`, headers: { 'x-user': xUser(superAdminPrincipal(b)) } })
  ])
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400])

  const { db, sql } = server.platformatic
  const [{ count }] = await db.query(sql`SELECT count(*)::int AS count FROM users WHERE role = 'super-admin'`)
  assert.equal(count, 1)
})
