/// <reference path="../global.d.ts" />
'use strict'

const fp = require('fastify-plugin')

function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

// Generated report reads (list, get by id, count) only return the reports of
// the applications the user can read. Internal calls pass no request context
// and are not filtered. Generated writes are disabled in platformatic.json.
module.exports = fp(async function (app) {
  app.platformatic.addEntityHooks('report', {
    find: async (find, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user) opts.where = req.applicationFilter(opts.where, 'applicationId')
      return find(opts)
    },
    count: async (count, opts = {}) => {
      const req = requestOf(opts.ctx)
      if (req?.user) opts.where = req.applicationFilter(opts.where, 'applicationId')
      return count(opts)
    }
  })
}, {
  name: 'visibility'
})
