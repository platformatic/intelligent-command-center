/// <reference path="../global.d.ts" />
'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')

// Tells open browsers that users, teams, memberships or Watt assignments
// changed, so their lists and grants reload without a manual refresh. The
// signal carries no data: every authenticated session receives it and then
// reloads only what its own permissions allow.
const DEBOUNCE_MS = 200

/** @param {import('fastify').FastifyInstance} app */
async function accessUpdatesPlugin (app) {
  const mainServiceUrl = app.config.PLT_MAIN_SERVICE_URL
  let timer = null

  async function send () {
    timer = null
    try {
      const { statusCode, body } = await request(`${mainServiceUrl}/api/updates/icc`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-plt-icc-session-secret': process.env.PLT_ICC_SESSION_SECRET
        },
        body: JSON.stringify({
          topic: 'ui-updates/access',
          type: 'access-changed',
          scope: 'authenticated',
          data: {}
        })
      })
      await body.dump()
      if (statusCode !== 204) {
        app.log.warn({ statusCode }, 'failed to send the access update')
      }
    } catch (err) {
      app.log.warn({ err }, 'failed to send the access update')
    }
  }

  // One edit can touch several rows (replacing a team's Watts, for example):
  // collapse the burst into a single signal.
  app.decorate('notifyAccessChanged', () => {
    if (timer) return
    timer = setTimeout(send, DEBOUNCE_MS)
    timer.unref()
  })

  app.addHook('onClose', async () => {
    if (timer) clearTimeout(timer)
  })
}

module.exports = fp(accessUpdatesPlugin, { name: 'access-updates', dependencies: ['config'] })
