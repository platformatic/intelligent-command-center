'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  // Generate and persist the pattern-predicted schedule for one application (the next
  // PLT_SCALER_PATTERN_PREDICTION_DAYS days, per time window, upserted into time_window_predictions)
  // and replace its candidate suggestions. The predictions plugin otherwise updates them daily;
  // this is the manual trigger.
  app.post('/applications/:applicationId/predictions', {
    handler: async (request, reply) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:write', applicationId)

      await app.updateApplicationPredictions(applicationId)
      return reply.code(204).send()
    }
  })
}, { name: 'predictions-routes', dependencies: ['pattern-predictor'] })
