/// <reference path="../global.d.ts" />

'use strict'

const errors = require('../plugins/errors')

// Narrows a graph to the applications the caller can read: nodes of hidden
// applications are dropped, together with every link and service dependency
// that points to one of them. A link endpoint without an application (outside
// traffic) stays.
function filterGraph (graph, allowed) {
  if (allowed === '*' || graph === null) return graph

  const visible = new Set(allowed)
  const isVisible = (applicationId) => applicationId === null || applicationId === undefined || visible.has(applicationId)

  const applications = []
  for (const application of graph.applications || []) {
    if (!visible.has(application.id)) continue
    const services = []
    for (const service of application.services || []) {
      if (Array.isArray(service.dependencies)) {
        services.push({ ...service, dependencies: service.dependencies.filter((dep) => isVisible(dep.applicationId)) })
      } else {
        services.push(service)
      }
    }
    applications.push({ ...application, services })
  }

  const links = []
  for (const link of graph.links || []) {
    if (isVisible(link.source?.applicationId) && isVisible(link.target?.applicationId)) {
      links.push(link)
    }
  }

  return { applications, links }
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  app.get('/graph', {
    schema: {
      operationId: 'getGenerationGraph',
      querystring: {
        type: 'object',
        properties: {
          generationId: { type: 'string' }
        },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            applications: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  services: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: true
                    }
                  }
                },
                required: ['id', 'name', 'services'],
                additionalProperties: false
              }
            },
            links: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  source: {
                    type: 'object',
                    properties: {
                      applicationId: { type: 'string', nullable: true },
                      serviceId: { type: 'string', nullable: true },
                      telemetryId: { type: 'string' }
                    },
                    required: ['applicationId', 'serviceId', 'telemetryId'],
                    additionalProperties: false
                  },
                  target: {
                    type: 'object',
                    properties: {
                      applicationId: { type: 'string', nullable: true },
                      serviceId: { type: 'string', nullable: true },
                      telemetryId: { type: 'string' }
                    },
                    required: ['applicationId', 'serviceId', 'telemetryId'],
                    additionalProperties: false
                  },
                  requestsAmount: { type: 'string' },
                  responseTime: { type: 'string' }
                },
                required: ['source', 'target', 'requestsAmount', 'responseTime'],
                additionalProperties: false
              }
            }
          },
          required: ['applications', 'links'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const logger = req.log
      const ctx = { req, logger }

      const generationId = req.query.generationId

      const lastGeneration = await app.getLatestGeneration(ctx)
      if (lastGeneration === null) {
        throw errors.NoGenerationsFound()
      }

      if (
        generationId === undefined ||
        generationId === lastGeneration.id
      ) {
        return filterGraph(await app.getMainGraph(lastGeneration, ctx), req.allowedApplicationIds())
      }

      const generation = await app.getGenerationById(generationId)
      if (generation === null) {
        throw errors.GenerationNotFound(generationId)
      }

      return filterGraph(await app.getHistoryGraph(generation), req.allowedApplicationIds())
    }
  })
}
