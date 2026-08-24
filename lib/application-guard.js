'use strict'

const fp = require('fastify-plugin')
const { LRUCache } = require('lru-cache')
const { request } = require('undici')
const { urlFor } = require('./clients-plugin')
const errors = require('./errors')

// The application `deleted` flag lives only on control-plane's `applications`
// table. Rather than mirroring it onto every table with an application_id,
// services ask control-plane whether an application is still usable before
// accepting input for it.
//
// Answers are memoised for a short window: ingestion paths (traffic-inspector
// routes, cron job sync) can be called repeatedly for the same application,
// and an archive taking effect a few seconds late is harmless — the data is
// still reconciled by control-plane.

const DEFAULT_TTL = 30_000
const DEFAULT_MAX = 1024

/**
 * @param {object} [opts]
 * @param {number} [opts.ttl] How long an answer stays memoised, in ms.
 * @param {number} [opts.max] How many applications to memoise at once. Beyond
 *   this the least recently used answers are dropped, so a service that sees a
 *   long tail of application ids cannot grow the cache without bound.
 * @param {boolean} [opts.failOpen] What to do when control-plane cannot be
 *   reached. `false` (the default) rejects the input, which is what job
 *   scheduling wants: a job registered by mistake keeps firing on its own.
 *   `true` accepts it, which is what high-volume ingestion wants: a
 *   control-plane blip should not throw away traffic for every application.
 */
function applicationGuard (opts = {}) {
  const ttl = opts.ttl ?? DEFAULT_TTL
  const max = opts.max ?? DEFAULT_MAX
  const failOpen = opts.failOpen ?? false

  return fp(async function (app) {
    const cache = new LRUCache({ max, ttl })
    const baseUrl = urlFor('control-plane')

    async function fetchIsActive (applicationId) {
      const query = new URLSearchParams({
        'where.id.eq': applicationId,
        'where.deleted.eq': 'false',
        limit: '1'
      })

      const { statusCode, body } = await request(`${baseUrl}/applications/?${query}`)
      if (statusCode < 200 || statusCode > 299) {
        // The body has to be consumed even when it is of no interest, or the
        // connection stays checked out of the pool.
        await body.dump()
        throw new errors.ApplicationCheckFailedError(applicationId, statusCode)
      }

      const applications = await body.json()
      return Array.isArray(applications) && applications.length > 0
    }

    app.decorate('isApplicationActive', async (applicationId) => {
      const cached = cache.get(applicationId)
      if (cached !== undefined) return cached

      let active
      try {
        active = await fetchIsActive(applicationId)
      } catch (err) {
        if (!failOpen) throw err

        app.log.warn(
          { err, applicationId },
          'Could not check application with control-plane, accepting input'
        )
        // Deliberately not cached: the next call should try again rather than
        // stay optimistic for the whole TTL.
        return true
      }

      cache.set(applicationId, active)
      return active
    })

    // Positive results are the ones worth dropping eagerly: once an
    // application is archived we want the guard to start rejecting without
    // waiting out the TTL.
    app.decorate('forgetApplication', (applicationId) => {
      cache.delete(applicationId)
    })

    app.addHook('onClose', async () => {
      cache.clear()
    })
  })
}

module.exports = { applicationGuard }
