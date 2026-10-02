'use strict'

const fp = require('fastify-plugin')

const suggestionDetailsSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    when: { type: 'string' },
    whenLocal: { type: 'string' },
    confidence: { type: 'number' }
  }
}

const suggestionSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    minPods: { type: 'integer' },
    status: { type: 'string' },
    expiresAt: { type: ['string', 'null'] },
    details: suggestionDetailsSchema
  }
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.get('/applications/:applicationId/suggestions', {
    schema: {
      querystring: {
        type: 'object',
        properties: { tz: { type: 'string' } }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            suggestions: {
              type: 'array',
              items: suggestionSchema
            },
            acceptedSuggestions: {
              type: 'array',
              items: suggestionSchema
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)
      const clientTimezone = request.query.tz
      return app.getSuggestions(applicationId, clientTimezone)
    }
  })

  app.get('/applications/:applicationId/suggestions/:suggestionId/details', {
    schema: {
      response: {
        200: {
          type: 'object',
          properties: {
            occurrences: { type: 'array', items: { type: 'string' } },
            distribution: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  date: { type: 'string' },
                  baseline: { type: 'integer' },
                  effects: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        delta: { type: 'integer' }
                      }
                    }
                  }
                }
              }
            },
            effects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  when: { type: 'string' },
                  delta: { type: 'integer' },
                  confidence: { type: 'number' },
                  included: { type: 'boolean' }
                }
              }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const { applicationId, suggestionId } = request.params
      request.assertCan('app:read', applicationId)
      return app.getSuggestionDetails(applicationId, suggestionId)
    }
  })

  app.post('/applications/:applicationId/suggestions/:suggestionId/accept', {
    schema: {
      body: {
        type: 'object',
        properties: { expiresAt: { type: ['string', 'null'] } }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' }
          }
        }
      }
    },
    handler: async (request) => {
      const { applicationId, suggestionId } = request.params
      request.assertCan('app:write', applicationId)
      const suggestionAcceptance = request.body ?? {}

      return app.acceptSuggestion(
        applicationId,
        suggestionId,
        suggestionAcceptance
      )
    }
  })

  app.post('/applications/:applicationId/suggestions/:suggestionId/cancel', {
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
      const { applicationId, suggestionId } = request.params
      request.assertCan('app:write', applicationId)
      return app.cancelSuggestion(applicationId, suggestionId)
    }
  })
}, {
  name: 'suggestions-routes',
  dependencies: ['suggestions']
})
