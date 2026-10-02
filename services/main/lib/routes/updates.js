'use strict'

const { UnauthorizedRouteError } = require('../errors')

async function assertInternalPublisher (request) {
  const secret = process.env.PLT_ICC_SESSION_SECRET
  if (!secret || request.headers['x-plt-icc-session-secret'] !== secret) {
    throw new UnauthorizedRouteError(request.method, request.url)
  }
}

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  fastify.post('/updates/icc', {
    preHandler: assertInternalPublisher,
    schema: {
      body: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          type: { type: 'string' },
          data: { type: 'object' }
        },
        required: ['topic']
      }
    },
    handler: async (request, reply) => {
      const message = request.body
      fastify.emitUpdate(message, { namespace: 'icc' })
      return reply.code(204).send()
    }
  })

  fastify.post('/updates/applications/:id', {
    preHandler: assertInternalPublisher,
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          topic: { type: 'string' },
          type: { type: 'string' },
          data: { type: 'object' }
        },
        required: ['topic']
      }
    },
    handler: async (request, reply) => {
      const applicationId = request.params.id
      const namespace = `applications/${applicationId}`
      const message = request.body

      fastify.emitUpdate(message, { namespace })
      return reply.code(204).send()
    }
  })
}
