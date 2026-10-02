'use strict'

const fp = require('fastify-plugin')
const { LRUCache } = require('lru-cache')
const { request } = require('undici')
const authContextPlugin = require('./auth-context-plugin')
const { urlFor } = require('./clients-plugin')
const permissions = require('./permissions')
const errors = require('./errors')

// Grants resolved from a `grantsRef` are cached as long as user-manager's own
// grant cache, so a change is visible to every service within the same window.
const GRANTS_TTL = 5_000
const GRANTS_MAX = 10_000

const NO_APPLICATION = '00000000-0000-0000-0000-000000000000'

// Registers `lib/auth-context-plugin.js` and adds permission helpers to every
// request:
//
// - `req.can(permission, applicationId)`
// - `req.assertCan(permission, applicationId)`, throwing a 403
// - `req.allowedApplicationIds()`, `'*'` or a list of ids
// - `req.applicationFilter(where, field)`, a sql-mapper `where` narrowed to
//   the visible applications
// - `req.isUserRequest()`, true when a user or deploy-token principal is set
//
// A request without `x-user` comes from another ICC service, an
// internal-secret call or a machine route. The gateway already scoped those,
// so the helpers do not restrict them.
async function permissionsPlugin (app, opts) {
  await app.register(authContextPlugin)

  const cache = new LRUCache({ max: GRANTS_MAX, ttl: opts.grantsTtl ?? GRANTS_TTL })

  async function fetchGrants (userId) {
    const cached = cache.get(userId)
    if (cached) return cached

    const secret = process.env.PLT_ICC_SESSION_SECRET
    const { statusCode, body } = await request(`${urlFor('user-manager')}/internal/grants/${encodeURIComponent(userId)}`, {
      method: 'GET',
      headers: { 'x-plt-icc-session-secret': secret }
    })
    if (statusCode !== 200) {
      await body.dump()
      throw new errors.GrantsResolutionFailedError(userId, statusCode)
    }
    const payload = await body.json()
    cache.set(userId, payload)
    return payload
  }

  app.addHook('onRequest', async (req) => {
    const user = req.user
    if (!user || user.type === 'deploy-token' || user.grants || !user.grantsRef) return

    const resolved = await fetchGrants(user.grantsRef)
    user.grants = resolved.grants
    if (resolved.role) user.role = resolved.role
  })

  app.decorateRequest('isUserRequest', function () {
    return Boolean(this.user)
  })

  app.decorateRequest('can', function (permission, applicationId) {
    if (!this.user) return true
    return permissions.can(this.user, permission, applicationId)
  })

  app.decorateRequest('assertCan', function (permission, applicationId) {
    if (!this.can(permission, applicationId)) {
      throw new errors.PermissionDeniedError(permission, applicationId ?? '*')
    }
  })

  app.decorateRequest('allowedApplicationIds', function () {
    if (!this.user) return '*'
    return permissions.allowedApplicationIds(this.user)
  })

  app.decorateRequest('applicationFilter', function (where = {}, field = 'applicationId') {
    return applicationFilter(this.allowedApplicationIds(), where, field)
  })

  app.addHook('onClose', async () => {
    cache.clear()
  })
}

// Merges the visible application ids into a sql-mapper `where` clause. An
// existing condition on the same field is intersected, never widened.
function applicationFilter (allowed, where = {}, field = 'applicationId') {
  if (allowed === '*') return where

  let ids = allowed
  const current = where?.[field]
  if (current) {
    if (current.eq !== undefined) {
      ids = ids.includes(current.eq) ? [current.eq] : []
    }
    if (Array.isArray(current.in)) {
      ids = ids.filter((id) => current.in.includes(id))
    }
    if (current.neq !== undefined) {
      ids = ids.filter((id) => id !== current.neq)
    }
    if (Array.isArray(current.nin)) {
      ids = ids.filter((id) => !current.nin.includes(id))
    }
  }

  // sql-mapper renders an empty `in` as invalid SQL, so an empty
  // intersection becomes a condition that no row can match.
  if (ids.length === 0) {
    return { ...where, [field]: { in: [NO_APPLICATION] } }
  }
  const rest = { ...(current || {}) }
  delete rest.eq
  delete rest.in
  delete rest.neq
  delete rest.nin
  return { ...where, [field]: { ...rest, in: ids } }
}

module.exports = fp(permissionsPlugin, { name: 'icc-permissions' })
module.exports.applicationFilter = applicationFilter
