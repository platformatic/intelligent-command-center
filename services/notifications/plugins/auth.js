'use strict'

const fp = require('fastify-plugin')
const permissionsPlugin = require('../../../lib/permissions-plugin')
const { PermissionDeniedError } = require('../../../lib/errors')

module.exports = fp(async function (app) {
  await app.register(permissionsPlugin)
  const secret = app.env.PLT_ICC_SESSION_SECRET

  app.decorateRequest('assertNotificationService', function () {
    if (this.isUserRequest() || this.headers['x-plt-icc-session-secret'] !== secret) {
      throw new PermissionDeniedError('notifications:send', '*')
    }
  })

  app.decorateRequest('assertNotificationSettings', function () {
    if (!this.isUserRequest()) {
      this.assertNotificationService()
      return
    }
    this.assertCan('system:write')
  })
}, { name: 'auth', dependencies: ['env'] })
