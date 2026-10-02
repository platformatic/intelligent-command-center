'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')
const { decide } = require('../lib/authorize-decision')

// Loads the user of a session from the database, so role changes and
// removals apply on the next request. Sessions written before Phase 3 hold
// the whole user row; they still carry the id.
async function loadSessionUser (app, sessionUser) {
  if (sessionUser.id) return app.loadUser(sessionUser.id)
  return null
}

// A user row still holding the retired global `admin` role (a request served
// between the code and data rollout) gets `user` rights; its Watt rights
// come from its Default team membership.
function effectiveGlobalRole (role) {
  return role === 'super-admin' ? 'super-admin' : 'user'
}

function principalFor (user, grants) {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    role: effectiveGlobalRole(user.role),
    grants
  }
}

async function plugin (app) {
  app.decorate('loadSessionPrincipal', async (req) => {
    const sessionUser = req.session.get('user')
    if (!sessionUser) throw new errors.MissingCredentialsError()

    const user = await loadSessionUser(app, sessionUser)
    if (!user) throw new errors.SessionUserNotFoundError()

    const normalized = { ...user, role: effectiveGlobalRole(user.role) }
    const grants = await app.getGrants(normalized)
    return principalFor(normalized, grants)
  })

  app.post('/authorize', {
    logLevel: 'warn',
    schema: {
      body: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          path: { type: 'string' }
        },
        required: ['method', 'path']
      }
    }
  }, async (req) => {
    const principal = await app.loadSessionPrincipal(req)
    const { method, path } = req.body
    const decision = decide({ user: principal, grants: principal.grants, method, path })
    if (!decision.authorized) {
      req.log.info({ userId: principal.id, method, path, reason: decision.reason }, 'request not authorized')
    }
    return { ...decision, user: principal }
  })
}

module.exports = fp(plugin, { name: 'authorize', dependencies: ['grants'] })
