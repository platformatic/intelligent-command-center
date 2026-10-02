/// <reference path="../global.d.ts" />

'use strict'

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  app.post('/routes', {
    schema: {
      operationId: 'saveUrlsRoutes',
      body: {
        type: 'object',
        properties: {
          routes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                applicationId: { type: 'string' },
                serviceId: { type: 'string' },
                url: { type: 'string' },
                route: { type: 'string' }
              },
              required: ['applicationId', 'serviceId', 'url', 'route']
            }
          }
        }
      }
    },
    handler: async (req) => {
      const { routes } = req.body

      // Reported by risk-service without a user
      for (const route of routes) {
        req.assertCan('app:write', route.applicationId)
      }

      const ctx = { logger: req.log, req }

      // A runtime can keep reporting routes for a short while after its
      // application has been archived. Drop those instead of rejecting the
      // whole batch, which may carry routes for other applications too.
      const accepted = await filterActiveApplications(routes, ctx)
      if (accepted.length === 0) return

      await app.saveRoutes(accepted, ctx)
    }
  })

  async function filterActiveApplications (routes, ctx) {
    const applicationIds = [...new Set(routes.map((route) => route.applicationId))]

    const active = new Set()
    await Promise.all(applicationIds.map(async (applicationId) => {
      if (await app.isApplicationActive(applicationId)) {
        active.add(applicationId)
      } else {
        ctx.logger.info(
          { applicationId },
          'Ignoring reported routes: application does not exist or has been archived'
        )
      }
    }))

    return routes.filter((route) => active.has(route.applicationId))
  }
}
