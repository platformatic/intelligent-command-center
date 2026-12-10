'use strict'

const path = require('node:path')
const { createReadStream } = require('node:fs')
const { Transform } = require('node:stream')
const { parse } = require('@fastify/cookie')
const fp = require('fastify-plugin')
const { MissingSessionCookie } = require('../errors')

async function plugin (app) {
  app.decorate('afterOAuth2Flow', async (user, req, res) => {
    let loginData
    try {
      loginData = await app.loginUser({
        email: user.email,
        username: user.username,
        externalId: user.externalId,
        role: user.role || 'user',
        // OIDC only: the account is bound to the identity, see
        // docs/oidc-login-design.md
        emailVerified: user.emailVerified,
        requireVerifiedEmail: user.requireVerifiedEmail,
        identity: user.identity
      })
    } catch (err) {
      // Not invited: back to the login page with a reason instead of an
      // error response. The email shows which address the provider returned.
      if (err.code === 'PLT_MAIN_UNKNOWN_USER' && res) {
        req?.log.info({ email: user.email }, 'login refused: no ICC account for this email')
        const query = new URLSearchParams({ error: 'unknown_user', email: user.email ?? '' })
        return res.redirect(`${app.config.PLT_MAIN_URL}/?${query}`)
      }
      if (err.code === 'PLT_MAIN_SSO_LOGIN_REFUSED' && res) {
        req?.log.info({ email: user.email, reason: err.reason }, 'login refused by user-manager')
        const query = new URLSearchParams({ error: err.reason, email: user.email ?? '' })
        return res.redirect(`${app.config.PLT_MAIN_URL}/?${query}`)
      }
      throw err
    }
    app.log.info({ loggedInUser: loginData.user })

    if (req) {
      await app.saveUserLoginEvent(
        req,
        loginData.user.id,
        loginData.user.username
      ).catch((err) => {
        req.log.error({ err }, 'Failed to save user login event')
      })
    }

    const redirectTarget = app.config.PLT_MAIN_URL
    const { sessionCookie } = loginData
    if (!sessionCookie) {
      throw new MissingSessionCookie()
    }
    const parsed = parse(sessionCookie)
    const [key, value] = Object.entries(parsed)[0]
    if (app.config.DEV === true) {
      const stream = createReadStream(path.join(__dirname, '..', '..', '..', 'frontend', 'public', 'dev-login.html'))
      const replacer = new Transform({
        transform (chunk, encoding, callback) {
          const str = chunk.toString()
          callback(null, str.replace('{{REDIRECT_URL}}', redirectTarget))
        }
      })
      return res.setCookie(key, value, {
        path: '/',
        httpOnly: true
      }).type('text/html').send(stream.pipe(replacer))
    }
    return res.setCookie(key, value, {
      path: '/',
      httpOnly: true
    }).redirect(redirectTarget)
  })
}
plugin[Symbol.for('skip-override')] = true

module.exports = fp(plugin, {
  name: 'authentication'
})
