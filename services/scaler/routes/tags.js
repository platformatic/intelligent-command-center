'use strict'

const fp = require('fastify-plugin')

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  const tagParamsSchema = {
    type: 'object',
    properties: {
      applicationId: { type: 'string', format: 'uuid' },
      tagId: { type: 'string', format: 'uuid' }
    }
  }
  // (a color as GitHub's: #rrggbb)
  const tagProperties = {
    name: { type: 'string', minLength: 1, maxLength: 50, pattern: '\\S' },
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }
  }
  // (unknown fields refused, not removed as Fastify's Ajv does with `additionalProperties: false`)
  const tagPropertyNames = { enum: Object.keys(tagProperties) }

  app.get('/applications/:applicationId/tags', {
    schema: {
      params: tagParamsSchema,
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              color: { type: ['string', 'null'] }
            }
          }
        }
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      request.assertCan('app:read', applicationId)

      return app.getTags(applicationId)
    }
  })

  app.post('/applications/:applicationId/tags', {
    schema: {
      params: tagParamsSchema,
      body: {
        type: 'object',
        propertyNames: tagPropertyNames,
        required: ['name'],
        properties: tagProperties
      }
    },
    handler: async (request) => {
      const applicationId = request.params.applicationId
      const tag = request.body
      request.assertCan('app:write', applicationId)

      return app.createTag(applicationId, tag)
    }
  })

  app.patch('/applications/:applicationId/tags/:tagId', {
    schema: {
      params: tagParamsSchema,
      body: {
        type: 'object',
        propertyNames: tagPropertyNames,
        minProperties: 1,
        properties: tagProperties
      }
    },
    handler: async (request, reply) => {
      const { applicationId, tagId } = request.params
      const tagChange = request.body
      request.assertCan('app:write', applicationId)

      await app.updateTag(applicationId, tagId, tagChange)
      reply.code(204)
    }
  })

  app.delete('/applications/:applicationId/tags/:tagId', {
    schema: { params: tagParamsSchema },
    handler: async (request, reply) => {
      const { applicationId, tagId } = request.params
      request.assertCan('app:write', applicationId)

      await app.deleteTag(applicationId, tagId)
      reply.code(204)
    }
  })
}, {
  name: 'tags-routes',
  dependencies: ['tags']
})
