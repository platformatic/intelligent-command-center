'use strict'

const fp = require('fastify-plugin')
const permissionsPlugin = require('../../../lib/permissions-plugin')

// Parses the gateway's `x-user` into `req.user` and adds the permission
// helpers (`req.can`, `req.assertCan`, ...).
module.exports = fp(async function (app) {
  await app.register(permissionsPlugin)
}, { name: 'auth' })
