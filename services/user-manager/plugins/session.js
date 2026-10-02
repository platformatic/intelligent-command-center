'use strict'
/// <reference path="../global.d.ts" />

const fp = require('fastify-plugin')

/** @param {import('fastify').FastifyInstance} app */
async function sessionPlugin (app, opts) {
  app.register(require('@fastify/secure-session'), {
    sessionName: 'session',
    cookieName: 'auth-cookie-name',
    cookie: {
      path: '/'
    },
    key: app.config.PLT_USER_MANAGER_SESSION_SECRET_KEY
  })

  // The user reaches user-manager routes through the gateway, which sets
  // `x-user` after /authorize. Only the GitHub token still comes from the
  // session.
  app.addHook('onRequest', async (req) => {
    if (req.session && req.session.get('ghAccessToken')) {
      req.headers['x-github-token'] = req.session.get('ghAccessToken')
    }
  })
}

module.exports = fp(sessionPlugin, { name: 'session', dependencies: ['config', 'cookie'] })
