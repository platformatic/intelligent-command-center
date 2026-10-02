'use strict'

const fp = require('fastify-plugin')
const permissionsPlugin = require('../../../lib/permissions-plugin')

module.exports = fp(async function (app) {
  await app.register(permissionsPlugin)
})
