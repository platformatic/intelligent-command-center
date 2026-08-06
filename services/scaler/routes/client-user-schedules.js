'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')

const createClientUserScheduleBodySchema = {
  type: 'object',
  additionalProperties: false,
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
}

const clientUserScheduleSchema = {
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

function getDeployTokenPrincipal (request) {
  const value = request.headers['x-user']
  if (typeof value !== 'string') {
    throw new errors.CLIENT_USER_SCHEDULE_AUTH_REQUIRED()
  }

  let principal
  try {
    principal = JSON.parse(value)
  } catch {
    throw new errors.CLIENT_USER_SCHEDULE_AUTH_REQUIRED()
  }

  if (principal?.type !== 'deploy-token' || typeof principal.applicationId !== 'string') {
    throw new errors.CLIENT_USER_SCHEDULE_AUTH_REQUIRED()
  }

  return principal
}

module.exports = fp(async function clientUserSchedulesRoutes (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.get('/user-schedules', {
    schema: {
      response: {
        200: {
          type: 'array',
          items: clientUserScheduleSchema
        }
      }
    },
    handler: async (request) => {
      const { applicationId } = getDeployTokenPrincipal(request)
      return app.getUserSchedules(applicationId)
    }
  })

  app.post('/user-schedules', {
    schema: {
      body: createClientUserScheduleBodySchema,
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
      const { applicationId } = getDeployTokenPrincipal(request)
      const { id } = await app.createUserSchedule(applicationId, request.body)
      return { id }
    }
  })

  app.delete('/user-schedules/:userScheduleId', {
    schema: {
      params: {
        type: 'object',
        properties: {
          userScheduleId: { type: 'string' }
        },
        required: ['userScheduleId']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            status: { type: 'string' }
          },
          required: ['id', 'status']
        }
      }
    },
    handler: async (request) => {
      const { applicationId } = getDeployTokenPrincipal(request)
      return app.cancelUserSchedule(
        applicationId,
        request.params.userScheduleId
      )
    }
  })
}, {
  name: 'client-user-schedules-routes',
  dependencies: ['user-schedules']
})
