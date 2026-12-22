'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  // Rerun the pattern model for one application: its suggestions and decompositions per time
  // window, then its suggestions auto-applied (when on). The predictions plugin otherwise reruns it
  // daily; this is the manual trigger.
  app.post('/applications/:applicationId/predictions', {
    schema: {
      params: {
        type: 'object',
        properties: { applicationId: { type: 'string', format: 'uuid' } },
        required: ['applicationId']
      }
    },
    handler: async (request, reply) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:write', applicationId)

      await app.updateAndAutoApplyPredictions(applicationId)
      return reply.code(204).send()
    }
  })
}, { name: 'predictions-routes', dependencies: ['pattern-predictor'] })
