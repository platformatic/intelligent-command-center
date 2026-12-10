'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { getServer, createUser } = require('../helper')

test('should store the super admin on boot', async (t) => {
  const superAdminEmail = 'john@doe.com'
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = superAdminEmail

  const server = await getServer(t)

  const foundUser = await server.platformatic.entities.user.find({
    where: { email: { eq: superAdminEmail } }
  })
  assert.equal(foundUser.length, 1)
  assert.equal(foundUser[0].email, superAdminEmail)
  assert.equal(foundUser[0].externalId, null)
  assert.equal(foundUser[0].joined, false)
  assert.equal(foundUser[0].username, null)
  assert.equal(foundUser[0].role, 'super-admin')
})

test('add multiple super admins', async (t) => {
  const superAdminEmails = 'john@doe.com,foo@bar.com, hey@hello.com'
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = superAdminEmails

  const server = await getServer(t)

  const foundUsers = await server.platformatic.entities.user.find()
  assert.equal(foundUsers.length, 3)

  assert.equal(foundUsers[0].email, 'john@doe.com')
  assert.equal(foundUsers[0].externalId, null)
  assert.equal(foundUsers[0].joined, false)
  assert.equal(foundUsers[0].username, null)
  assert.equal(foundUsers[0].role, 'super-admin')

  assert.equal(foundUsers[1].email, 'foo@bar.com')
  assert.equal(foundUsers[1].externalId, null)
  assert.equal(foundUsers[1].joined, false)
  assert.equal(foundUsers[1].username, null)
  assert.equal(foundUsers[1].role, 'super-admin')

  assert.equal(foundUsers[2].email, 'hey@hello.com')
  assert.equal(foundUsers[2].externalId, null)
  assert.equal(foundUsers[2].joined, false)
  assert.equal(foundUsers[2].username, null)
  assert.equal(foundUsers[2].role, 'super-admin')
})

test('promotes an existing account and is idempotent', async (t) => {
  const first = await getServer(t)
  await createUser(first, { email: 'Admin@Doe.com'.toLowerCase(), role: 'user' })
  await createUser(first, { email: 'other@doe.com', role: 'user' })

  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = ' ADMIN@doe.com , new@doe.com'
  const second = await getServer(t)
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = ' ADMIN@doe.com , new@doe.com'
  const third = await getServer(t)

  const users = await third.platformatic.entities.user.find({ orderBy: [{ field: 'email', direction: 'asc' }] })
  assert.deepEqual(users.map((u) => [u.email, u.role]), [
    ['admin@doe.com', 'super-admin'],
    ['new@doe.com', 'super-admin'],
    ['other@doe.com', 'user']
  ])

  const promoted = users[0]
  assert.deepEqual(await second.getGrants(promoted), { all: 'admin', apps: {} })
})

test('reads the super-admins of the OIDC login', async (t) => {
  t.after(() => { delete process.env.PLT_SSO_ENABLED })
  process.env.PLT_SSO_ENABLED = 'true'
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = 'john@doe.com'
  process.env.PLT_SSO_SUPER_ADMIN_EMAILS = 'Admin@Example.com'

  const server = await getServer(t)

  const found = await server.platformatic.entities.user.find({ orderBy: [{ field: 'email', direction: 'asc' }] })
  assert.deepEqual(found.map((u) => [u.email, u.role, u.joined]), [
    ['admin@example.com', 'super-admin', false],
    ['john@doe.com', 'super-admin', false]
  ])
})

test('ignores the super-admins of the OIDC login while it is disabled', async (t) => {
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = 'john@doe.com'
  process.env.PLT_SSO_SUPER_ADMIN_EMAILS = 'admin@example.com'

  const server = await getServer(t)

  const found = await server.platformatic.entities.user.find({})
  assert.deepEqual(found.map((u) => u.email), ['john@doe.com'])
})
