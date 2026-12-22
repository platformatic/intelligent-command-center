'use strict'

const liveSettingsSchema = {
  type: 'object',
  properties: {
    enabled: { type: 'boolean' },
    maxScaleUpStep: { type: 'integer', minimum: 1 },
    scaleUpAfterScaleUpMs: { type: 'integer', minimum: 0 },
    scaleUpAfterScaleDownMs: { type: 'integer', minimum: 0 },
    scaleDownAfterScaleUpMs: { type: 'integer', minimum: 0 },
    scaleDownAfterScaleDownMs: { type: 'integer', minimum: 0 }
  },
  required: [
    'enabled',
    'maxScaleUpStep',
    'scaleUpAfterScaleUpMs',
    'scaleUpAfterScaleDownMs',
    'scaleDownAfterScaleUpMs',
    'scaleDownAfterScaleDownMs'
  ]
}

const plannerSettingsSchema = {
  type: 'object',
  properties: {
    suggestionMinConfidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    autoApplySuggestions: { type: 'boolean' },
    scheduleFields: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string', enum: ['pods', 'hours', 'repeat', 'name', 'tags'] },
          isDisplayed: { type: 'boolean' }
        },
        required: ['key', 'isDisplayed'],
        propertyNames: { enum: ['key', 'isDisplayed'] }
      }
    }
  },
  required: ['suggestionMinConfidence', 'autoApplySuggestions', 'scheduleFields']
}

const applicationSettingsSchema = {
  type: 'object',
  properties: {
    live: liveSettingsSchema,
    planner: plannerSettingsSchema
  },
  required: ['live', 'planner']
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  app.get('/applications/:applicationId/settings', {
    schema: {
      operationId: 'getApplicationSettings',
      params: {
        type: 'object',
        properties: { applicationId: { type: 'string', format: 'uuid' } },
        required: ['applicationId']
      },
      response: { 200: applicationSettingsSchema }
    },
    handler: async (request) => {
      const { applicationId } = request.params
      request.assertCan('app:read', applicationId)
      return app.getApplicationSettings(applicationId)
    }
  })

  // `minimums`: lower bounds that depend on the scaler's configuration, so they cannot be in the schema
  app.get('/applications/:applicationId/settings/defaults', {
    schema: {
      operationId: 'getDefaultApplicationSettings',
      params: {
        type: 'object',
        properties: { applicationId: { type: 'string', format: 'uuid' } },
        required: ['applicationId']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            defaults: applicationSettingsSchema,
            minimums: {
              type: 'object',
              properties: {
                live: {
                  type: 'object',
                  properties: { scaleDownAfterScaleUpMs: { type: 'integer' } },
                  required: ['scaleDownAfterScaleUpMs']
                }
              },
              required: ['live']
            }
          },
          required: ['defaults', 'minimums']
        }
      }
    },
    handler: async (request) => {
      const { applicationId } = request.params
      request.assertCan('app:read', applicationId)
      return {
        defaults: app.defaultApplicationSettings,
        minimums: { live: { scaleDownAfterScaleUpMs: app.minScaleDownAfterScaleUpMs } }
      }
    }
  })

  // Only the changed settings are sent, in their part; the others are kept. Unknown settings are
  // refused with `propertyNames`: Fastify's Ajv removes additional properties instead of refusing
  // them, so a misspelt one would be saved as nothing
  app.patch('/applications/:applicationId/settings', {
    schema: {
      operationId: 'updateApplicationSettings',
      params: {
        type: 'object',
        properties: { applicationId: { type: 'string', format: 'uuid' } },
        required: ['applicationId']
      },
      body: {
        type: 'object',
        properties: {
          live: {
            type: 'object',
            properties: liveSettingsSchema.properties,
            propertyNames: { enum: Object.keys(liveSettingsSchema.properties) }
          },
          planner: {
            type: 'object',
            properties: plannerSettingsSchema.properties,
            propertyNames: { enum: Object.keys(plannerSettingsSchema.properties) }
          }
        },
        propertyNames: { enum: ['live', 'planner'] },
        minProperties: 1
      },
      response: { 200: applicationSettingsSchema }
    },
    handler: async (request) => {
      const { applicationId } = request.params
      const applicationSettingChanges = request.body
      request.assertCan('app:write', applicationId)
      return app.updateApplicationSettings(applicationId, applicationSettingChanges)
    }
  })
}
