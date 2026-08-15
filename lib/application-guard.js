'use strict'

const fp = require('fastify-plugin')
const { urlFor } = require('./clients-plugin')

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

/**
 * @param {object} [opts]
 * @param {number} [opts.ttl] How long an answer stays memoised, in ms.
 * @param {boolean} [opts.failOpen] What to do when control-plane cannot be
 *   reached. `false` (the default) rejects the input, which is what job
 *   scheduling wants: a job registered by mistake keeps firing on its own.
 *   `true` accepts it, which is what high-volume ingestion wants: a
 *   control-plane blip should not throw away traffic for every application.
 */
function applicationGuard (opts = {}) {
  const ttl = opts.ttl ?? DEFAULT_TTL
  const failOpen = opts.failOpen ?? false

  return fp(async function (app) {
    const cache = new Map()
    const baseUrl = urlFor('control-plane')

    async function fetchIsActive (applicationId) {
      const query = new URLSearchParams({
        'where.id.eq': applicationId,
        'where.deleted.eq': 'false',
        limit: '1'
      })

      const res = await fetch(`${baseUrl}/applications/?${query}`)
      if (!res.ok) {
        throw new Error(
          `Failed to check application ${applicationId}: control-plane responded ${res.status}`
        )
      }

      const applications = await res.json()
      return Array.isArray(applications) && applications.length > 0
    }

    app.decorate('isApplicationActive', async (applicationId) => {
      const cached = cache.get(applicationId)
      if (cached !== undefined && cached.expiresAt > Date.now()) {
        return cached.active
      }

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

      cache.set(applicationId, { active, expiresAt: Date.now() + ttl })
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
