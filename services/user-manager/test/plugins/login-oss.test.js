'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const Module = require('node:module')
const { join } = require('node:path')
const { getServer, createUser } = require('../helper')

// The OSS version of ICC ships without lib/login-identity.js. Here the module
// is made unresolvable, which is what plugins/login.js finds there.
const LOGIN_IDENTITY = join(__dirname, '..', '..', 'lib', 'login-identity.js')

function hideLoginIdentity (t) {
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    let resolved
    try {
      resolved = Module._resolveFilename(request, parent, isMain)
    } catch {
      return originalLoad.call(this, request, parent, isMain)
    }
    if (resolved === LOGIN_IDENTITY) {
      const err = new Error(`Cannot find module '${request}'`)
      err.code = 'MODULE_NOT_FOUND'
      throw err
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  t.after(() => { Module._load = originalLoad })
}

test('without the OIDC module, a login with an identity is refused and the others work', async (t) => {
  hideLoginIdentity(t)

  const server = await getServer(t)
  await createUser(server, { email: 'alice@example.com' })

  const refused = await server.inject({
    method: 'POST',
    path: '/login',
    body: {
      email: 'alice@example.com',
      emailVerified: true,
      identity: { connectionId: 'test-oidc', issuer: 'https://idp.example.org', subject: 'sub-alice' }
    }
  })
  assert.equal(refused.statusCode, 501)
  assert.equal(refused.json().code, 'PLT_USER_MANAGER_SSO_NOT_AVAILABLE')

  const { db, sql } = server.platformatic
  const [{ count }] = await db.query(sql`SELECT count(*)::int AS count FROM user_identities`)
  assert.equal(count, 0)

  const allowed = await server.inject({ method: 'POST', path: '/login', body: { email: 'alice@example.com' } })
  assert.equal(allowed.statusCode, 200)
})

test('without the OIDC module, the super-admins of the OIDC login are ignored', async (t) => {
  hideLoginIdentity(t)
  t.after(() => { delete process.env.PLT_SSO_ENABLED })
  process.env.PLT_SSO_ENABLED = 'true'
  process.env.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL = 'john@doe.com'
  process.env.PLT_SSO_SUPER_ADMIN_EMAILS = 'admin@example.com'

  const server = await getServer(t)

  const found = await server.platformatic.entities.user.find({})
  assert.deepEqual(found.map((u) => u.email), ['john@doe.com'])
})
