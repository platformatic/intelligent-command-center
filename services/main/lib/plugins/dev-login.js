'use strict'

const fp = require('fastify-plugin')
const { DevLoginDisabledError, DevLoginInvalidEmailError } = require('../errors')

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Development-only login as any existing account, for testing teams and
// permissions with several users when only GitHub login is available. It
// bypasses authentication, so it is off unless PLT_DEV_LOGIN_AS=true and
// must never be enabled on a shared or production installation.
//
// The account must already exist in user-manager (invite it first): the
// login goes through the normal user lookup, so the role and teams come
// from the database.
function isEnabled () {
  return process.env.PLT_DEV_LOGIN_AS === 'true'
}

/** @param {import('fastify').FastifyInstance} app */
async function devLogin (app) {
  if (isEnabled()) {
    app.log.warn('PLT_DEV_LOGIN_AS is enabled: anyone can log in as any existing account. Never use it outside local development.')
  }

  app.get('/api/login/dev', {
    schema: {
      querystring: {
        type: 'object',
        properties: { email: { type: 'string', maxLength: 255 } },
        required: ['email']
      }
    }
  }, async (req, res) => {
    if (!isEnabled()) throw new DevLoginDisabledError()

    const email = req.query.email.trim().toLowerCase()
    if (!EMAIL_RE.test(email)) throw new DevLoginInvalidEmailError(req.query.email)

    req.log.warn({ email }, 'development login as another account')
    await app.afterOAuth2Flow({
      email,
      username: email.split('@')[0],
      externalId: `dev|${email}`
    }, req, res)
  })
}

module.exports = fp(devLogin, {
  name: 'dev-login',
  dependencies: ['authentication']
})
