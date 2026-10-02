/// <reference path="../global.d.ts" />
'use strict'

const errors = require('../lib/errors')
const { normalizeEmail } = require('../lib/normalize-email')

const GLOBAL_ROLES = ['super-admin', 'user']

// The request behind a generated route, if any. Internal calls (login,
// bootstrap, invitations) run without one.
function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

// Narrows a `where` to the caller's own row. Returns null when the caller's
// condition on `id` already excludes it.
function selfOnly (where = {}, userId) {
  const cond = where.id
  if (cond) {
    if (cond.eq !== undefined && cond.eq !== userId) return null
    if (Array.isArray(cond.in) && !cond.in.includes(userId)) return null
    if (cond.neq !== undefined && cond.neq === userId) return null
    if (Array.isArray(cond.nin) && cond.nin.includes(userId)) return null
  }
  return { ...where, id: { eq: userId } }
}

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  const { db, sql } = fastify.platformatic

  async function countSuperAdmins (tx = db) {
    const [{ count }] = await tx.query(sql`SELECT count(*)::int AS count FROM users WHERE role = 'super-admin'`)
    return count
  }

  // Demotions and removals count the remaining super-admins before writing.
  // They run under one transaction-scoped advisory lock so two concurrent
  // changes cannot each see a second super-admin and remove both.
  const SUPER_ADMIN_LOCK = 734001
  function withSuperAdminLock (fn) {
    return db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(${SUPER_ADMIN_LOCK})`)
      return fn(tx)
    })
  }

  // Generated user routes are super-admin only. The gateway enforces it for
  // writes; this is the service-side check.
  function assertSuperAdmin (req, action) {
    if (req?.user && req.user.role !== 'super-admin') {
      throw new errors.SuperAdminRequiredError(action)
    }
  }

  async function changeRole (save, req, theUser, role) {
    if (!GLOBAL_ROLES.includes(role)) {
      throw new errors.InvalidRoleError(role, GLOBAL_ROLES.join(', '))
    }
    if (role === theUser.role) return theUser

    assertSuperAdmin(req, 'change a role')
    if (req?.user && req.user.id === theUser.id) {
      throw new errors.SelfModificationError('change the role of')
    }

    const saved = await withSuperAdminLock(async (tx) => {
      // Re-read under the lock: another request may have changed the role.
      const [current] = await tx.query(sql`SELECT role FROM users WHERE id = ${theUser.id}`)
      if (current?.role === 'super-admin' && await countSuperAdmins(tx) <= 1) {
        throw new errors.LastSuperAdminError()
      }
      return save({ input: { id: theUser.id, role }, tx })
    })
    fastify.invalidateGrants(theUser.id)
    return saved
  }

  fastify.platformatic.addEntityHooks('user', {
    save: async (save, opts) => {
      const req = requestOf(opts.ctx)

      if (opts.input.id) {
        const found = await fastify.platformatic.entities.user.find({
          where: { id: { eq: opts.input.id } }
        })
        const theUser = found[0]
        if (!theUser) throw new errors.UserNotFoundError(opts.input.id)

        // First login of an invited user: record the identity provider data.
        if (!req && theUser.joined === false && opts.input.joined === true) {
          const joined = await save({
            input: {
              id: theUser.id,
              joined: true,
              externalId: opts.input.externalId,
              username: opts.input.username
            }
          })
          // Pending becomes Active in the Users table.
          fastify.notifyAccessChanged()
          return joined
        }

        // Callers can change only the global role.
        if (opts.input.role) {
          return changeRole(save, req, theUser, opts.input.role)
        }
        return theUser
      }

      // Accounts are created through the invitation service; the generated
      // route remains for compatibility and never sends email.
      assertSuperAdmin(req, 'create users')
      const email = normalizeEmail(opts.input.email)
      if (email) {
        const existing = await fastify.platformatic.entities.user.find({
          where: { email: { eq: email } }
        })
        if (existing.length > 0) {
          throw new errors.UserAlreadyExistsError(email)
        }
      }

      const created = await save({
        input: {
          joined: false,
          email,
          username: opts.input.username,
          externalId: opts.input.externalId,
          role: 'user'
        }
      })
      fastify.notifyAccessChanged()
      return created
    },

    delete: async (del, opts) => {
      const req = requestOf(opts.ctx)
      if (!req) {
        const deleted = await del(opts)
        fastify.invalidateGrants('*')
        return deleted
      }

      assertSuperAdmin(req, 'remove users')
      const deleted = await withSuperAdminLock(async (tx) => {
        const targets = await fastify.platformatic.entities.user.find({ where: opts.where, tx })
        let superAdmins = 0
        for (const target of targets) {
          if (req.user && target.id === req.user.id) {
            throw new errors.SelfModificationError('remove')
          }
          if (target.role === 'super-admin') superAdmins++
        }
        if (superAdmins > 0 && superAdmins >= await countSuperAdmins(tx)) {
          throw new errors.LastSuperAdminError()
        }
        return del({ ...opts, tx })
      })
      fastify.invalidateGrants('*')
      return deleted
    },

    // Account lists expose every email: generated reads are super-admin only.
    // Other users see only their own row. Internal calls pass no request.
    find: async (find, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user && req.user.role !== 'super-admin') {
        const where = selfOnly(opts.where, req.user.id)
        if (!where) return []
        opts.where = where
      }
      return find(opts)
    },
    count: async (count, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user && req.user.role !== 'super-admin') {
        const where = selfOnly(opts.where, req.user.id)
        if (!where) return 0
        opts.where = where
      }
      return count(opts)
    }
  })

  // The current user with the effective grant set, reloaded on every call so
  // a role or team change shows without a new login.
  fastify.get('/me', async (req, reply) => {
    if (!req.session.get('user')) {
      return reply.code(401).send({
        statusCode: 401,
        error: 'Unauthorized'
      })
    }
    const principal = await fastify.loadSessionPrincipal(req)
    const [user] = await fastify.platformatic.entities.user.find({ where: { id: { eq: principal.id } } })
    return { ...user, role: principal.role, grants: principal.grants }
  })
}
