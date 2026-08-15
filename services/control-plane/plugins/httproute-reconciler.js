'use strict'

const fp = require('fastify-plugin')
const { resolveActuation } = require('../lib/actuation')

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  if (!enabled) return

  app.onBecomeLeader(async () => {
    await reconcileHTTPRoutes(app)
  })

  async function reconcileHTTPRoutes (app) {
    // Distinct application labels, in SQL. Not a paged read of version rows:
    // find() defaults to LIMIT 10 and this spans every application, so a cap
    // silently drops applications -- and offset paging is no better, because a
    // transition removing a row from the filtered statuses between pages shifts
    // the window and skips one. The label list is small and bounded by the number
    // of applications, so it needs neither.
    const { db, sql } = app.platformatic
    const labelRows = await db.query(sql`
      SELECT DISTINCT vr.app_label AS "appLabel"
      FROM version_registry vr
      JOIN applications a ON a.id = vr.application_id
      WHERE a.deleted = false
        AND vr.status IN ('active', 'draining', 'staged')
    `)

    if (labelRows.length === 0) {
      app.log.info('httproute reconciler: no active, draining, or staged versions found')
      return
    }

    let reconciled = 0
    let skipped = 0

    for (const { appLabel } of labelRows) {
      try {
        // Active version, routing metadata, all backends, and generation come
        // from one database snapshot. Splitting the active-label read from the
        // desired-state read lets an intervening cutover stamp the old active as
        // production with the new generation, which the provider must accept.
        const desired = await app.getCurrentRouting(appLabel)
        if (!desired.productionVersion) {
          app.log.warn({ appLabel }, 'httproute reconciler: no active version, skipping')
          skipped++
          continue
        }

        // Advise mode: ICC actuates no routing, so it must not rebuild the route
        // on failover. The external actor owns cluster routing state.
        if (app.resolveSkewPolicy) {
          const { mode } = await app.resolveSkewPolicy(desired.applicationId)
          if (resolveActuation(mode).routing !== 'apply') {
            app.log.info({ appLabel }, 'httproute reconciler: advise mode, skipping route rebuild')
            skipped++
            continue
          }
        }

        await app.applyHTTPRoute({
          appName: appLabel,
          namespace: desired.namespace,
          pathPrefix: desired.pathPrefix,
          hostname: desired.hostname,
          routingGeneration: desired.routingGeneration,
          productionVersion: desired.productionVersion,
          drainingVersions: desired.drainingVersions,
          stagedVersions: desired.stagedVersions,
          applicationId: desired.applicationId
        }, { logger: app.log })

        reconciled++
      } catch (err) {
        app.log.error({ err, appLabel }, 'httproute reconciler: failed to reconcile app')
      }
    }

    app.log.info({
      reconciled,
      skipped,
      total: labelRows.length
    }, 'httproute reconciler: reconciliation complete')
  }
}, {
  name: 'httproute-reconciler',
  dependencies: ['env', 'leader', 'version-registry', 'gateway']
})
