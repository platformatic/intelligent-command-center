'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function userSchedulesRoutes (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.get('/applications/:applicationId/user-schedules', {
    schema: {
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              minPods: { type: 'integer' },
              status: { type: 'string' },
              startsAt: { type: 'string' },
              timezone: { type: 'string' },
              expiresAt: { type: ['string', 'null'] }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)
      return app.getUserSchedules(applicationId)
    }
  })

  app.post('/applications/:applicationId/user-schedules', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          startsAt: { type: 'string' },
          durationMinutes: { type: 'integer' },
          rrule: { type: ['string', 'null'] },
          timezone: { type: 'string' },
          minPods: { type: 'integer', minimum: 1 }
        },
        required: [
          'name',
          'startsAt',
          'durationMinutes',
          'timezone',
          'minPods'
        ]
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' }
          },
          required: ['id']
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:write', applicationId)
      const userSchedule = request.body

      const { id } = await app.createUserSchedule(applicationId, userSchedule)
      return { id }
    }
  })

  app.get('/applications/:applicationId/user-schedules/:userScheduleId/details', {
    schema: {
      response: {
        200: {
          type: 'object',
          properties: {
            occurrences: { type: 'array', items: { type: 'string' } }
          },
          required: ['occurrences']
        }
      }
    },
    handler: async (request) => {
      const { applicationId, userScheduleId } = request.params
      request.assertCan('app:read', applicationId)
      return app.getUserScheduleDetails(applicationId, userScheduleId)
    }
  })

  app.post(
    '/applications/:applicationId/user-schedules/:userScheduleId/cancel',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string' }
            }
          }
        }
      },
      handler: async (request) => {
        const { applicationId, userScheduleId } = request.params
        request.assertCan('app:write', applicationId)
        return app.cancelUserSchedule(applicationId, userScheduleId)
      }
    }
  )
}, {
  name: 'user-schedules-routes',
  dependencies: ['user-schedules']
})
