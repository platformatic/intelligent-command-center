'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  app.get('/applications/:applicationId/suggestions', {
    schema: {
      params: {
        type: 'object',
        properties: { applicationId: { type: 'string', format: 'uuid' } },
        required: ['applicationId']
      },
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              timeZone: { type: 'string' },
              start: { type: 'string' },
              end: { type: 'string' },
              recurrence: { type: 'array', items: { type: 'string' } },
              pods: { type: 'integer' },
              confidence: { type: 'string' },
              priority: { type: 'integer' }
            },
            required: ['timeZone', 'start', 'end', 'recurrence', 'pods', 'confidence', 'priority']
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)

      const { planner: plannerSettings } = await app.getApplicationSettings(applicationId)
      return app.getSuggestionStretches(applicationId, plannerSettings.suggestionMinConfidence)
    }
  })
}, {
  name: 'suggestions-routes',
  dependencies: ['suggestions']
})
