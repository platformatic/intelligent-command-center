/// <reference path="../global.d.ts" />
'use strict'

const { normalizeEmail } = require('../lib/normalize-email')
const { loadLoginIdentity } = require('../lib/optional-login-identity')

// Bootstraps super-admins from PLT_USER_MANAGER_SUPER_ADMIN_EMAIL and, where
// the OIDC login exists, from its own list (see lib/login-identity.js). A
// missing account is created; an existing one is promoted. Runs after
// migrations, so an installation left without a super-admin can recover by
// setting the variable and restarting.
/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  const { user: userEntity } = fastify.platformatic.entities
  const { db, sql } = fastify.platformatic
  const superAdminEmails = [
    ...(fastify.config.PLT_USER_MANAGER_SUPER_ADMIN_EMAIL?.split(',') ?? []),
    ...(loadLoginIdentity()?.ssoSuperAdminEmails(fastify.config) ?? [])
  ]

  for (const rawEmail of superAdminEmails) {
    const email = normalizeEmail(rawEmail)
    if (!email) continue

    const found = await userEntity.find({ where: { email: { eq: email } } })
    if (found.length === 0) {
      await userEntity.insert({
        inputs: [{ email, role: 'super-admin', joined: false }],
        skipAuth: true
      })
      fastify.log.info({ email }, 'created super-admin')
    } else if (found[0].role !== 'super-admin') {
      await db.query(sql`UPDATE users SET role = 'super-admin' WHERE id = ${found[0].id}`)
      fastify.log.info({ email }, 'promoted existing user to super-admin')
    }
  }

  const [{ count }] = await db.query(sql`SELECT count(*)::int AS count FROM users WHERE role = 'super-admin'`)
  if (count === 0) {
    fastify.log.warn(
      'No super-admin exists. User, team and system management is unavailable. ' +
      'Set PLT_USER_MANAGER_SUPER_ADMIN_EMAIL to an existing or new email and restart user-manager.'
    )
  }
}
