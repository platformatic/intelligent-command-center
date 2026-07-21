'use strict'

const fp = require('fastify-plugin')

// Planner read routes — transport only: schemas + thin handlers over the planner plugin's
// decorators (plugins/planner.js owns the queries). One route per concern so the UI can
// fetch/preload them independently instead of being tied to one bundled payload.

const rangeQuerystring = {
  type: 'object',
  required: ['from', 'to'],
  properties: {
    from: { type: 'string', format: 'date-time' },
    to: { type: 'string', format: 'date-time' }
  }
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.get('/applications/:applicationId/planner/history', {
    schema: {
      querystring: rangeQuerystring,
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              slotStart: { type: 'string' },
              pods: { type: 'integer' },
              actualPods: { type: ['integer', 'null'] },
              category: { type: ['integer', 'null'] }
            }
          }
        }
      }
    },
    handler: async (req) =>
      app.getPlannerHistory(
        req.params.applicationId,
        new Date(req.query.from),
        new Date(req.query.to)
      )
  })

  app.get('/applications/:applicationId/planner/predictions', {
    schema: {
      querystring: rangeQuerystring,
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              slotStart: { type: 'string' },
              predictedPods: { type: 'integer' },
              category: { type: ['integer', 'null'] }
            }
          }
        }
      }
    },
    handler: async (req) =>
      app.getPlannerPredictions(
        req.params.applicationId,
        new Date(req.query.from),
        new Date(req.query.to)
      )
  })

  app.get('/applications/:applicationId/planner/config', {
    schema: {
      response: {
        200: {
          type: 'object',
          properties: {
            clusterTimezone: { type: 'string' },
            windowMinutes: { type: 'number' },
            categories: {
              type: ['object', 'null'],
              properties: {
                values: {
                  type: 'array',
                  items: { type: 'number' }
                },
                categoriesCount: { type: 'integer' },
                updatedAt: { type: 'string' }
              }
            }
          }
        }
      }
    },
    handler: async (req) => app.getPlannerConfig(req.params.applicationId)
  })
}, { name: 'planner-routes', dependencies: ['planner'] })
