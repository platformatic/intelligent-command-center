'use strict'

const fp = require('fastify-plugin')
const {
  uiScheduleResponseSchema,
  applicationParamsSchema,
  scheduleOperationsSchema,
  formatScheduleSchemaErrors
} = require('./schedule-schemas')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  // Not the generated GET /schedules: it returns the table's columns (the duration, not the end).
  app.get('/applications/:applicationId/schedules', {
    schema: {
      params: applicationParamsSchema,
      response: { 200: { type: 'array', items: uiScheduleResponseSchema } }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)

      return app.getSchedulesInForce(applicationId)
    }
  })

  app.post('/applications/:applicationId/schedules/batch', {
    schema: {
      params: applicationParamsSchema,
      body: scheduleOperationsSchema
    },
    schemaErrorFormatter: formatScheduleSchemaErrors,
    handler: async (request, reply) => {
      const applicationId = request.params.applicationId
      const scheduleOperations = request.body.operations
      request.assertCan('app:write', applicationId)

      await app.saveScheduleOperations(applicationId, scheduleOperations)
      return reply.code(204).send()
    }
  })
}, {
  name: 'schedules-routes',
  dependencies: ['schedules']
})
