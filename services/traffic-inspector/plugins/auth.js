/// <reference path="../global.d.ts" />

'use strict'

const fp = require('fastify-plugin')
const permissionsPlugin = require('../../../lib/permissions-plugin')
const { applicationFilter } = require('../../../lib/permissions-plugin')
const permissions = require('../../../lib/permissions')
const { PermissionDeniedError } = require('../../../lib/errors')

// Generated routes pass `{ app, reply }` as the hook context. Internal entity
// calls pass no context and are not restricted.
function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  await app.register(permissionsPlugin)

  // A recommendation covers every application. Without a single application
  // to check, a user needs admin rights on every Watt.
  app.decorateRequest('assertCanWriteAllApplications', function () {
    const user = this.user
    if (!user) return
    if (permissions.isSuperAdmin(user) || user.grants?.all === 'admin') return
    throw new PermissionDeniedError('app:write', '*')
  })

  // Changing a recommendation's status affects the routes of every
  // application it covers, so the user must be an admin of all of them.
  app.decorateRequest('assertCanWriteRecommendation', async function (recommendationId) {
    if (!await this.canWriteRecommendation(recommendationId)) {
      throw new PermissionDeniedError('app:write', '*')
    }
  })

  app.decorateRequest('canWriteRecommendation', async function (recommendationId) {
    if (!this.user) return true
    const applicationIds = await getRecommendationApplicationIds(recommendationId)
    if (applicationIds.length === 0) {
      return permissions.isSuperAdmin(this.user) || this.user.grants?.all === 'admin'
    }
    for (const applicationId of applicationIds) {
      if (!this.can('app:write', applicationId)) return false
    }
    return true
  })

  async function getRecommendationApplicationIds (recommendationId) {
    const { db, sql } = app.platformatic
    const rows = await db.query(sql`
      SELECT DISTINCT application_id AS "applicationId"
      FROM recommendations_routes
      WHERE recommendation_id = ${recommendationId}
    `)
    const ids = []
    for (const row of rows) {
      ids.push(row.applicationId)
    }
    return ids
  }

  // A recommendation is visible when it has a route of a visible application.
  async function recommendationFilter (req, where) {
    const allowed = req.allowedApplicationIds()
    if (allowed === '*') return where

    const ids = []
    if (allowed.length > 0) {
      const { db, sql } = app.platformatic
      const rows = await db.query(sql`
        SELECT DISTINCT recommendation_id AS "id"
        FROM recommendations_routes
        WHERE application_id IN (${sql.join(allowed.map((id) => sql`${id}`), sql`, `)})
      `)
      for (const row of rows) {
        ids.push(row.id)
      }
    }
    return applicationFilter(ids, where, 'id')
  }

  app.platformatic.addEntityHooks('recommendation', {
    find: async (find, opts) => {
      const req = requestOf(opts?.ctx)
      if (req?.user) opts.where = await recommendationFilter(req, opts.where)
      return find(opts)
    },
    count: async (count, opts) => {
      const req = requestOf(opts?.ctx)
      if (req?.user) opts.where = await recommendationFilter(req, opts.where)
      return count(opts)
    }
  })

  for (const entityName of ['recommendationsRoute', 'interceptorConfig', 'routeExample']) {
    app.platformatic.addEntityHooks(entityName, {
      find: async (find, opts) => {
        const req = requestOf(opts?.ctx)
        if (req?.user) opts.where = req.applicationFilter(opts.where, 'applicationId')
        return find(opts)
      },
      count: async (count, opts) => {
        const req = requestOf(opts?.ctx)
        if (req?.user) opts.where = req.applicationFilter(opts.where, 'applicationId')
        return count(opts)
      }
    })
  }
}, {
  name: 'auth'
})
