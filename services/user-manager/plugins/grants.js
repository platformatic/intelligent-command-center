/// <reference path="../global.d.ts" />
'use strict'

const fp = require('fastify-plugin')
const { LRUCache } = require('lru-cache')
const { computeGrants } = require('../lib/grants')
const errors = require('../lib/errors')

// user-manager runs as a single instance behind the gateway. If it is ever
// scaled out, move this cache to Valkey or lower the TTL: an invalidation
// here does not reach other instances.
const GRANTS_TTL = 5_000
const GRANTS_MAX = 10_000

/** @param {import('fastify').FastifyInstance} app */
async function grantsPlugin (app) {
  const cache = new LRUCache({ max: GRANTS_MAX, ttl: GRANTS_TTL })

  async function loadUser (id) {
    const rows = await app.platformatic.entities.user.find({
      where: { id: { eq: id } },
      skipAuth: true
    })
    return rows[0] ?? null
  }

  app.decorate('loadUser', loadUser)

  // Grants are keyed by user id. The role is part of the key so a promotion
  // or demotion is never served from a stale entry.
  app.decorate('getGrants', async (user) => {
    const key = `${user.id}:${user.role}`
    const cached = cache.get(key)
    if (cached) return cached
    const { db, sql } = app.platformatic
    const grants = await computeGrants(db, sql, user)
    cache.set(key, grants)
    return grants
  })

  // Team, membership and assignment changes are rare, so they drop the whole
  // cache rather than work out which users are affected.
  app.decorate('invalidateGrants', (userId) => {
    // Whatever changed a grant also changes what the UI lists show.
    app.notifyAccessChanged()
    if (!userId || userId === '*') {
      cache.clear()
      return
    }
    for (const key of cache.keys()) {
      if (key.startsWith(`${userId}:`)) cache.delete(key)
    }
  })

  // Resolves a `grantsRef` for lib/permissions-plugin.js when the gateway
  // could not inline the grant set. Authenticated with the ICC service secret;
  // the gateway refuses /user-manager/internal/* for browser sessions.
  app.get('/internal/grants/:userId', {
    logLevel: 'warn',
    schema: {
      hide: true,
      params: {
        type: 'object',
        properties: { userId: { type: 'string', format: 'uuid' } },
        required: ['userId']
      }
    }
  }, async (req) => {
    const secret = process.env.PLT_ICC_SESSION_SECRET
    if (!secret || req.headers['x-plt-icc-session-secret'] !== secret) {
      throw new errors.InternalRouteError()
    }
    const user = await loadUser(req.params.userId)
    if (!user) throw new errors.UserNotFoundError(req.params.userId)
    const grants = await app.getGrants(user)
    return { id: user.id, role: user.role, grants }
  })

  app.addHook('onClose', async () => {
    cache.clear()
  })
}

module.exports = fp(grantsPlugin, { name: 'grants', dependencies: ['access-updates'] })
