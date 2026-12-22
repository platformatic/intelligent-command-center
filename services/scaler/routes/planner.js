'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  app.get('/applications/:applicationId/planner/config', {
    schema: {
      params: {
        type: 'object',
        required: ['applicationId'],
        properties: { applicationId: { type: 'string', format: 'uuid' } }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            timezone: { type: 'string' },
            windowMinutes: { type: 'integer' },
            thresholds: { type: ['array', 'null'], items: { type: 'number' } },
            minPods: { type: 'integer' },
            maxPods: { type: 'integer' },
            firstDataAt: { type: ['string', 'null'], format: 'date-time' }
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

  const planLimitSchema = {
    type: 'object',
    properties: {
      minPods: { type: 'integer' },
      scheduleId: { type: ['string', 'null'] },
      // where the schedule setting it came from ('suggestion', 'user'); null: the application's own minimum
      source: { type: ['string', 'null'] }
    }
  }

  // The minimum in force now and the next change
  app.get('/applications/:applicationId/plan/now', {
    schema: {
      params: {
        type: 'object',
        required: ['applicationId'],
        properties: { applicationId: { type: 'string', format: 'uuid' } }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            current: {
              ...planLimitSchema,
              properties: {
                ...planLimitSchema.properties,
                endsAt: { type: ['string', 'null'], format: 'date-time' }
              }
            },
            next: {
              ...planLimitSchema,
              type: ['object', 'null'],
              properties: {
                ...planLimitSchema.properties,
                startsAt: { type: 'string', format: 'date-time' }
              }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)

      return app.getPlanNow(applicationId)
    }
  })

  app.get('/applications/:applicationId/history', {
    schema: {
      params: {
        type: 'object',
        required: ['applicationId'],
        properties: { applicationId: { type: 'string', format: 'uuid' } }
      },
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
              windowStart: { type: 'string' },
              windowEnd: { type: 'string' },
              minPods: { type: ['integer', 'null'] },
              scheduleId: { type: ['string', 'null'] },
              source: { type: ['string', 'null'] },
              pods: { type: ['integer', 'null'] }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      const from = new Date(request.query.from)
      const to = new Date(request.query.to)
      request.assertCan('app:read', applicationId)

      return app.getPlannerHistory(applicationId, from, to)
    }
  })
}, { name: 'planner-routes', dependencies: ['planner'] })
