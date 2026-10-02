'use strict'

const fp = require('fastify-plugin')

// Planner read routes — transport only: schemas + thin handlers over the planner plugin's
// decorators (plugins/planner/planner.js owns the queries). One route per concern so the UI can
// fetch/preload them independently instead of being tied to one bundled payload.

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.get('/applications/:applicationId/planner/history', {
    schema: {
      querystring: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: { type: 'string', format: 'date-time' },
          to: { type: 'string', format: 'date-time' }
        }
      },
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
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)
      const rangeStart = new Date(request.query.from)
      const rangeEnd = new Date(request.query.to)

      return app.getPlannerHistory(applicationId, rangeStart, rangeEnd)
    }
  })

  app.get('/applications/:applicationId/planner/predictions', {
    schema: {
      querystring: {
        type: 'object',
        required: ['from', 'to'],
        properties: {
          from: { type: 'string', format: 'date-time' },
          to: { type: 'string', format: 'date-time' }
        }
      },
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
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)
      const rangeStart = new Date(request.query.from)
      const rangeEnd = new Date(request.query.to)

      return app.getPlannerPredictions(applicationId, rangeStart, rangeEnd)
    }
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
                categoriesCount: { type: 'integer' }
              }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)
      return app.getPlannerConfig(applicationId)
    }
  })
}, { name: 'planner-routes', dependencies: ['planner'] })
