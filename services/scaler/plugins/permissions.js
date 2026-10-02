'use strict'

const fp = require('fastify-plugin')

// Generated routes pass ctx = { app, reply }; custom code may pass { req }.
function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

// Scopes every scaler entity with an `applicationId` column to the
// applications visible to the calling user. Only calls that carry a request
// context (the generated REST routes) are affected: internal code calling the
// entities without ctx, and requests without `x-user`, are not restricted.
//
// Generated REST writes are disabled in platformatic.json; the write hooks
// are defence in depth in case one is re-enabled.
module.exports = fp(async function (app) {
  const entities = app.platformatic.entities

  for (const [entityName, entity] of Object.entries(entities)) {
    const hasApplicationId = Object.values(entity.fields)
      .some((field) => field.camelcase === 'applicationId')
    if (!hasApplicationId) continue

    const primaryKey = entity.fields[entity.primaryKeys.values().next().value]?.camelcase

    async function existingApplicationIds (where) {
      const rows = await entity.find({ where, fields: ['applicationId'] })
      const ids = []
      for (const row of rows) {
        if (!ids.includes(row.applicationId)) ids.push(row.applicationId)
      }
      return ids
    }

    function assertWrite (req, applicationIds) {
      for (const applicationId of applicationIds) {
        req.assertCan('app:write', applicationId)
      }
    }

    app.platformatic.addEntityHooks(entityName, {
      find: async (find, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          opts = { ...opts, where: req.applicationFilter(opts.where, 'applicationId') }
        }
        return find(opts)
      },
      count: async (count, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          opts = { ...opts, where: req.applicationFilter(opts.where, 'applicationId') }
        }
        return count(opts)
      },
      save: async (save, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          const ids = []
          const input = opts.input ?? {}
          if (input.applicationId !== undefined) ids.push(input.applicationId)
          if (primaryKey && input[primaryKey] !== undefined) {
            const existing = await existingApplicationIds({ [primaryKey]: { eq: input[primaryKey] } })
            for (const id of existing) ids.push(id)
          }
          if (ids.length === 0) ids.push(null)
          assertWrite(req, ids)
        }
        return save(opts)
      },
      insert: async (insert, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          const ids = []
          for (const input of opts.inputs ?? []) ids.push(input.applicationId ?? null)
          assertWrite(req, ids)
        }
        return insert(opts)
      },
      delete: async (del, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          assertWrite(req, await existingApplicationIds(opts.where))
        }
        return del(opts)
      },
      updateMany: async (updateMany, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (req?.user) {
          const ids = await existingApplicationIds(opts.where)
          if (opts.input?.applicationId !== undefined) ids.push(opts.input.applicationId)
          assertWrite(req, ids)
        }
        return updateMany(opts)
      }
    })
  }
}, { name: 'scaler-permissions' })
