'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const { LoginError, UserManagerError, UnknownUserLoginError, SsoLoginRefusedError } = require('../errors')

// user-manager refusals tied to SSO, and the reason the login page shows.
const SSO_REFUSALS = {
  PLT_USER_MANAGER_SSO_ACCOUNT_BOUND: 'sso_account_bound',
  PLT_USER_MANAGER_SSO_EMAIL_MISSING: 'sso_email_missing',
  PLT_USER_MANAGER_SSO_EMAIL_UNVERIFIED: 'sso_email_unverified',
  PLT_USER_MANAGER_SSO_IDENTITY_CONFLICT: 'sso_identity_conflict'
}

const PLT_USER_MANAGER_URL = 'http://user-manager.plt.local'

async function plugin (app) {
  app.decorate('logoutUser', async function () {
    const res = await request(`${PLT_USER_MANAGER_URL}/logout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify({})
    })

    const returnCookies = res.headers['set-cookie']

    return returnCookies
  })

  app.decorate('loginUser', async function (userData) {
    const res = await request(`${PLT_USER_MANAGER_URL}/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(userData)
    })
    const output = await res.body.json()
    if (res.statusCode === 200) {
      return {
        sessionCookie: res.headers['set-cookie'],
        user: output
      }
    }
    const ssoReason = SSO_REFUSALS[output.code]
    if (ssoReason) {
      const err = new SsoLoginRefusedError(output.message)
      err.reason = ssoReason
      throw err
    }
    if (res.statusCode === 403) {
      throw new UnknownUserLoginError(output.message)
    }

    if (output.message) {
      throw new LoginError(output.message)
    }

    // unknown error
    throw new UserManagerError(JSON.stringify(output))
  })
}

module.exports = fp(plugin, {
  name: 'users',
  dependencies: ['config']
})
