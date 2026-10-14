'use strict'

const fp = require('fastify-plugin')

// A job belongs to the Watt in its `applicationId`. Jobs without one are ICC
// system jobs, visible and writable only by super-admins. Messages follow
// their job.
//
// Generated routes pass the request in `ctx`. Internal callers (the executor,
// custom routes, other plugins) do not, and are not restricted by the hooks:
// custom routes check with `app.jobPermissions`.

// Matches no row: serial ids start at 1.
const NO_JOB_ID = -1

function requestOf (ctx) {
  return ctx?.reply?.request ?? ctx?.req ?? null
}

function isRestricted (req) {
  return Boolean(req?.user) && !req.can('system:write')
}

function assertJobWrite (req, applicationId) {
  if (applicationId) {
    req.assertCan('app:write', applicationId)
  } else {
    req.assertCan('system:write')
  }
}

// `where` narrowed to the jobs a restricted user can read.
function visibleJobsWhere (req, where = {}) {
  const allowed = req.allowedApplicationIds()
  if (allowed === '*') {
    // Every Watt, but no system job.
    const current = where.applicationId || {}
    if (current.neq !== undefined && current.neq !== null) return where
    return { ...where, applicationId: { ...current, neq: null } }
  }

  // The `IN` of `applicationFilter` also excludes system jobs.
  return req.applicationFilter(where, 'applicationId')
}

// Intersects the `jobId` condition of `where` with `ids`.
function restrictJobIds (where = {}, ids) {
  const current = where.jobId
  let visible = ids
  if (current) {
    const kept = []
    for (const id of visible) {
      if (current.eq !== undefined && Number(current.eq) !== id) continue
      if (Array.isArray(current.in) && !current.in.map(Number).includes(id)) continue
      if (current.neq !== undefined && Number(current.neq) === id) continue
      if (Array.isArray(current.nin) && current.nin.map(Number).includes(id)) continue
      kept.push(id)
    }
    visible = kept
  }
  if (visible.length === 0) visible = [NO_JOB_ID]

  const rest = { ...(current || {}) }
  delete rest.eq
  delete rest.in
  delete rest.neq
  delete rest.nin
  return { ...where, jobId: { ...rest, in: visible } }
}

module.exports = fp(async function (app) {
  const { entities } = app.platformatic

  async function findJob (id, tx) {
    if (id === undefined || id === null) return null
    const [job] = await entities.job.find({ where: { id: { eq: id } }, tx })
    return job ?? null
  }

  async function findMessage (id, tx) {
    if (id === undefined || id === null) return null
    const [message] = await entities.message.find({ where: { id: { eq: id } }, tx })
    return message ?? null
  }

  async function visibleMessagesWhere (req, where, tx) {
    const jobs = await entities.job.find({ where: visibleJobsWhere(req), tx })
    const ids = []
    for (const job of jobs) ids.push(Number(job.id))
    return restrictJobIds(where, ids)
  }

  // A job created or changed through a generated route: checks the Watt it
  // belongs to and, when moved, the Watt it moves to.
  async function assertJobInputWrite (req, input, tx) {
    const existing = await findJob(input.id, tx)
    if (existing) {
      assertJobWrite(req, existing.applicationId)
      if (input.applicationId !== undefined && input.applicationId !== existing.applicationId) {
        assertJobWrite(req, input.applicationId)
      }
      return
    }
    assertJobWrite(req, input.applicationId)
  }

  async function assertJobsWrite (req, where, tx) {
    const jobs = await entities.job.find({ where, tx })
    for (const job of jobs) assertJobWrite(req, job.applicationId)
  }

  async function assertMessageInputWrite (req, input, tx) {
    const existing = await findMessage(input.id, tx)
    if (existing) {
      assertJobWrite(req, (await findJob(existing.jobId, tx))?.applicationId)
      if (input.jobId === undefined || String(input.jobId) === String(existing.jobId)) return
    }
    assertJobWrite(req, (await findJob(input.jobId, tx))?.applicationId)
  }

  async function assertMessagesWrite (req, where, tx) {
    const messages = await entities.message.find({ where, tx })
    const checked = new Set()
    for (const message of messages) {
      if (checked.has(message.jobId)) continue
      checked.add(message.jobId)
      assertJobWrite(req, (await findJob(message.jobId, tx))?.applicationId)
    }
  }

  // Other plugins wrap the same entity methods and some drop `ctx` when they
  // call the wrapped method (logical delete, job scheduling). Adding these
  // hooks once every plugin is loaded makes them the outermost wrappers, so
  // they always see the request of a generated route.
  app.addHook('onReady', async function () {
    addHooks()
  })

  function addHooks () {
    app.platformatic.addEntityHooks('job', {
      find: async (find, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) opts.where = visibleJobsWhere(req, opts.where)
        return find(opts)
      },
      count: async (count, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) opts.where = visibleJobsWhere(req, opts.where)
        return count(opts)
      },
      save: async (save, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) await assertJobInputWrite(req, opts.input, opts.tx)
        return save(opts)
      },
      insert: async (insert, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) {
          for (const input of opts.inputs) await assertJobInputWrite(req, input, opts.tx)
        }
        return insert(opts)
      },
      updateMany: async (updateMany, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) {
          await assertJobsWrite(req, opts.where, opts.tx)
          if (opts.input?.applicationId !== undefined) assertJobWrite(req, opts.input.applicationId)
        }
        return updateMany(opts)
      },
      delete: async (del, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) await assertJobsWrite(req, opts.where, opts.tx)
        return del(opts)
      }
    })

    app.platformatic.addEntityHooks('message', {
      find: async (find, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) opts.where = await visibleMessagesWhere(req, opts.where, opts.tx)
        return find(opts)
      },
      count: async (count, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) opts.where = await visibleMessagesWhere(req, opts.where, opts.tx)
        return count(opts)
      },
      save: async (save, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) await assertMessageInputWrite(req, opts.input, opts.tx)
        return save(opts)
      },
      insert: async (insert, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) {
          for (const input of opts.inputs) await assertMessageInputWrite(req, input, opts.tx)
        }
        return insert(opts)
      },
      updateMany: async (updateMany, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) {
          await assertMessagesWrite(req, opts.where, opts.tx)
          if (opts.input?.jobId !== undefined) {
            assertJobWrite(req, (await findJob(opts.input.jobId, opts.tx))?.applicationId)
          }
        }
        return updateMany(opts)
      },
      delete: async (del, opts = {}) => {
        const req = requestOf(opts.ctx)
        if (isRestricted(req)) await assertMessagesWrite(req, opts.where, opts.tx)
        return del(opts)
      }
    })
  }

  // For custom routes, which load rows without `ctx`. A missing row is left
  // to the route, which reports it.
  app.decorate('jobPermissions', {
    async assertCanWriteJob (req, jobId) {
      if (!isRestricted(req)) return
      const job = await findJob(jobId)
      if (job) assertJobWrite(req, job.applicationId)
    },
    async assertCanWriteMessage (req, messageId) {
      if (!isRestricted(req)) return
      const message = await findMessage(messageId)
      if (message) assertJobWrite(req, (await findJob(message.jobId))?.applicationId)
    }
  })
}, { name: 'job-permissions' })
