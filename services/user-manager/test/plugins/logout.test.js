'use strict'
const { test } = require('node:test')
const assert = require('node:assert')
const { getServer, createUserSessionCookie, createUser } = require('../helper')

test('should logout current', async (t) => {
  const server = await getServer(t)
  const user = await createUser(server, { email: 'john@doe.com' })
  const authCookie = createUserSessionCookie(server, user)
  const res = await server.inject({
    method: 'POST',
    path: '/logout',
    headers: {
      cookie: authCookie
    }
  })

  assert.equal(res.statusCode, 200)
  assert.match(res.headers['set-cookie'], /auth-cookie-name=;/)
})
