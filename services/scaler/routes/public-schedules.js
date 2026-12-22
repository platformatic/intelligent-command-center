'use strict'

const fp = require('fastify-plugin')
const {
  publicScheduleSchema,
  publicScheduleResponseSchema,
  scheduleParamsSchema,
  buildScheduleChangesSchema,
  formatScheduleSchemaErrors
} = require('./schedule-schemas')
const errors = require('../lib/errors')

// A deploy token is of one application: the gateway forwards it in the principal.
function getDeployTokenApplicationId (request) {
  const principal = request.user
  if (principal?.type !== 'deploy-token' || typeof principal.applicationId !== 'string') {
    throw new errors.DEPLOY_TOKEN_REQUIRED()
  }
  return principal.applicationId
}

// The schedules for a deploy token (the public API), the application taken from the token: Google Calendar's event
// shape. The table's generated /schedules routes are
// turned off (platformatic.json).
// Only the user's own schedules: applied suggestions are as if they did not exist.
module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  app.get('/schedules', {
    schema: {
      response: { 200: { type: 'array', items: publicScheduleResponseSchema } }
    },
    handler: async (request) => {
      const applicationId = getDeployTokenApplicationId(request)

      return app.getSchedulesInForce(applicationId, { source: 'user' })
    }
  })

  app.post('/schedules', {
    schema: { body: publicScheduleSchema, response: { 200: publicScheduleResponseSchema } },
    schemaErrorFormatter: formatScheduleSchemaErrors,
    handler: async (request) => {
      const applicationId = getDeployTokenApplicationId(request)
      const schedule = request.body

      await app.validateSchedulePods(applicationId, schedule.pods)
      const scheduleOperations = [{ op: 'create', schedule }]
      const [createdId] = await app.saveScheduleOperations(
        applicationId,
        scheduleOperations,
        { isDeploy: true }
      )
      return app.getSchedule(applicationId, createdId)
    }
  })

  app.patch('/schedules/:scheduleId', {
    schema: { params: scheduleParamsSchema, body: buildScheduleChangesSchema(publicScheduleSchema) },
    schemaErrorFormatter: formatScheduleSchemaErrors,
    handler: async (request, reply) => {
      const applicationId = getDeployTokenApplicationId(request)
      const scheduleId = request.params.scheduleId
      const scheduleChanges = request.body

      if (scheduleChanges.pods !== undefined) {
        await app.validateSchedulePods(applicationId, scheduleChanges.pods)
      }
      const scheduleOperations = [{ op: 'patch', id: scheduleId, changes: scheduleChanges }]
      await app.saveScheduleOperations(applicationId, scheduleOperations, { isDeploy: true })
      return reply.code(204).send()
    }
  })

  app.delete('/schedules/:scheduleId', {
    schema: { params: scheduleParamsSchema },
    handler: async (request, reply) => {
      const applicationId = getDeployTokenApplicationId(request)
      const scheduleId = request.params.scheduleId

      const scheduleOperations = [{ op: 'delete', id: scheduleId }]
      await app.saveScheduleOperations(applicationId, scheduleOperations, { isDeploy: true })
      return reply.code(204).send()
    }
  })
}, {
  name: 'public-schedules-routes',
  dependencies: ['schedules']
})
