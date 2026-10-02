'use strict'

const fp = require('fastify-plugin')
const permissionsPlugin = require('../../../lib/permissions-plugin')
const { PermissionDeniedError } = require('../../../lib/errors')

module.exports = fp(async function (app) {
  await app.register(permissionsPlugin)

  // Paths, DB operations, latencies and sync archives are keyed by telemetry
  // id, not by application, and a single trace can cross several
  // applications. They cannot be filtered per application, so a user must be
  // able to read every Watt.
  app.decorateRequest('assertCanReadAllApplications', function () {
    if (this.allowedApplicationIds() !== '*') {
      throw new PermissionDeniedError('app:read', '*')
    }
  })
}, { name: 'auth' })
