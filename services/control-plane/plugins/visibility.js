/// <reference path="../global.d.ts" />

'use strict'

const fp = require('fastify-plugin')

// Entities whose rows belong to one application, with the column holding its id.
const APPLICATION_ENTITIES = {
  application: 'id',
  applicationsConfig: 'applicationId',
  applicationState: 'applicationId',
  deployment: 'applicationId',
  instance: 'applicationId',
  versionRegistry: 'applicationId',
  deployToken: 'applicationId',
  skewProtectionPolicy: 'applicationId',
  versionAudit: 'applicationId',
  valkeyUser: 'applicationId'
}

// Entities that mix every application (the service graph, generation links,
// per-app-label routing counters). Only a principal that sees every Watt can
// read them; writing them is a system operation.
const GLOBAL_ENTITIES = [
  'graph',
  'generationsDeployment',
  'generationsApplicationsConfig',
  'routingGeneration'
]

// The request behind an entity call. Generated REST and GraphQL routes pass
// ctx = { app, reply }; internal callers pass no ctx and are never filtered.
function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

function userRequestOf (ctx) {
  const req = requestOf(ctx)
  return req?.user && typeof req.applicationFilter === 'function' ? req : null
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const { entities } = app.platformatic

  for (const [name, field] of Object.entries(APPLICATION_ENTITIES)) {
    if (!entities[name]) continue

    // Loads the application ids of every row a generated write would touch (an
    // empty `where` touches them all). Called without ctx, so the find hook
    // below does not narrow it.
    async function existingApplicationIds (where) {
      const rows = await entities[name].find({ where: where ?? {}, fields: [field], paginate: false })
      const ids = []
      for (const row of rows) ids.push(row[field])
      return ids
    }

    function assertWrite (req, applicationIds) {
      for (const applicationId of applicationIds) {
        req.assertCan('app:write', applicationId)
      }
    }

    app.platformatic.addEntityHooks(name, {
      find: async (find, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) opts.where = req.applicationFilter(opts.where, field)
        return find(opts)
      },
      count: async (count, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) opts.where = req.applicationFilter(opts.where, field)
        return count(opts)
      },
      // The generated mutations are disabled in platformatic.json. These guards
      // keep any write that still carries a request user app-scoped.
      save: async (save, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) {
          const input = opts.input || {}
          const id = input.id ?? opts.where?.id?.eq
          if (name === 'application') {
            if (id === undefined) req.assertCan('app:create')
            else req.assertCan('app:write', id)
          } else {
            const ids = id === undefined ? [] : await existingApplicationIds({ id: { eq: id } })
            if (input[field] !== undefined) ids.push(input[field])
            if (ids.length === 0) ids.push(null)
            assertWrite(req, ids)
          }
        }
        return save(opts)
      },
      insert: async (insert, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) {
          for (const input of opts.inputs || []) {
            if (name === 'application') req.assertCan('app:create')
            else req.assertCan('app:write', input[field] ?? null)
          }
        }
        return insert(opts)
      },
      updateMany: async (updateMany, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) {
          const ids = await existingApplicationIds(opts.where)
          if (opts.input?.[field] !== undefined) ids.push(opts.input[field])
          if (ids.length === 0) ids.push(null)
          assertWrite(req, ids)
        }
        return updateMany(opts)
      },
      delete: async (del, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req) {
          const ids = await existingApplicationIds(opts.where)
          if (ids.length === 0) ids.push(null)
          assertWrite(req, ids)
        }
        return del(opts)
      }
    })
  }

  for (const name of GLOBAL_ENTITIES) {
    if (!entities[name]) continue

    function assertSystemWrite (opts) {
      const req = userRequestOf(opts.ctx)
      if (req) req.assertCan('system:write')
    }

    app.platformatic.addEntityHooks(name, {
      find: async (find, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req && req.allowedApplicationIds() !== '*') return []
        return find(opts)
      },
      count: async (count, opts = {}) => {
        const req = userRequestOf(opts.ctx)
        if (req && req.allowedApplicationIds() !== '*') return 0
        return count(opts)
      },
      save: async (save, opts = {}) => { assertSystemWrite(opts); return save(opts) },
      insert: async (insert, opts = {}) => { assertSystemWrite(opts); return insert(opts) },
      updateMany: async (updateMany, opts = {}) => { assertSystemWrite(opts); return updateMany(opts) },
      delete: async (del, opts = {}) => { assertSystemWrite(opts); return del(opts) }
    })
  }
}, {
  name: 'visibility'
})

module.exports.APPLICATION_ENTITIES = APPLICATION_ENTITIES
module.exports.GLOBAL_ENTITIES = GLOBAL_ENTITIES
