'use strict'

const fp = require('fastify-plugin')
const notificationsPlugin = require('../../../lib/notifications-plugin')

// The client of the notifications service, for the alerts control-plane raises
// (an overdue retirement of a version, see durable-objects.js). Registered only
// with the session secret it needs, so a setup without it keeps working.
module.exports = fp(async function (app) {
  if (!process.env.PLT_ICC_SESSION_SECRET) {
    app.log.warn('PLT_ICC_SESSION_SECRET is not set: control-plane sends no notifications')
    return
  }

  await app.register(notificationsPlugin, { sourceService: 'control-plane' })
}, {
  name: 'notifications',
  dependencies: ['env']
})
