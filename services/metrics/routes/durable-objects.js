'use strict'

const { getDurableObjectsOverview, getDurableObjectsCharts, WINDOWS } = require('../lib/durable-objects')
const { checkAppIdParam } = require('../lib/access')

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  app.addHook('preHandler', checkAppIdParam)

  // The classes of Durable Objects of an application and its pods, with what
  // each is doing now
  app.get('/apps/:appId/durable-objects', {
    handler: async (req) => {
      const { appId } = req.params
      app.log.info({ appId }, 'Getting the Durable Objects metrics of the application')
      return getDurableObjectsOverview(appId)
    }
  })

  // The series of one class over a window, for the charts
  app.get('/apps/:appId/durable-objects/charts', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          namespace: { type: 'string', minLength: 1, maxLength: 256 },
          // The application exporting the class, when several export one with the same name
          service: { type: 'string', minLength: 1, maxLength: 256 },
          window: { type: 'integer', enum: WINDOWS, default: 60 }
        },
        required: ['namespace']
      }
    },
    handler: async (req) => {
      const { appId } = req.params
      const { namespace, window, service } = req.query
      app.log.info({ appId, namespace, window }, 'Getting the Durable Objects charts of the application')
      return getDurableObjectsCharts(appId, namespace, window, Date.now(), service ?? null)
    }
  })
}
