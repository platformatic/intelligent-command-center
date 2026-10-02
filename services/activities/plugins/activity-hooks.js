'use strict'

const fp = require('fastify-plugin')
const { PermissionDeniedError } = require('../../../lib/errors')

function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

// Generated `activity` routes pass the request in `ctx`. Internal callers
// (`POST /events`, other plugins) do not, and are not restricted.
// A restricted user sees the activities of the Watts they can read.
// Activities without an application (logins, user and team management) are
// for super-admins only.
function visibleWhere (req, where) {
  const filtered = req.applicationFilter(where, 'applicationId')
  if (req.can('system:write') || req.allowedApplicationIds() !== '*') return filtered
  return { ...filtered, applicationId: { ...(filtered.applicationId || {}), neq: null } }
}

function assertServiceCall (req) {
  if (req?.user) throw new PermissionDeniedError('system:events', '*')
}

module.exports = fp(async function (app) {
  app.platformatic.addEntityHooks('activity', {
    find: async (find, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user) opts.where = visibleWhere(req, opts.where)
      return find(opts)
    },
    count: async (count, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user) opts.where = visibleWhere(req, opts.where)
      return count(opts)
    },
    // The audit log is written by ICC services, which call without x-user.
    // No user, super-admins included, may write entries: the actor and event
    // fields come from the body.
    save: async (save, opts = {}) => {
      assertServiceCall(requestOf(opts.ctx))
      return save(opts)
    },
    insert: async (insert, opts = {}) => {
      assertServiceCall(requestOf(opts.ctx))
      return insert(opts)
    }
  })
}, { name: 'activity-hooks' })
