/// <reference path="../global.d.ts" />

'use strict'

const errors = require('../plugins/errors')

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  // The Durable Objects (Lavoratore) of an application, for the UI: see
  // describeDurableObjects in plugins/durable-objects.js
  app.get('/applications/:id/durable-objects', {
    logLevel: 'info',
    schema: {
      operationId: 'getApplicationDurableObjects',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            // Whether ICC orders the deployments (skew protection is on)
            orchestrated: { type: 'boolean' },
            versions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  versionLabel: { type: 'string' },
                  status: { type: 'string' },
                  approvalGeneration: { type: ['integer', 'null'] },
                  createdAt: { type: ['string', 'null'] },
                  drainedAt: { type: ['string', 'null'] },
                  expiredAt: { type: ['string', 'null'] },
                  overdueAt: { type: ['string', 'null'] },
                  drainStatus: { type: ['object', 'null'], additionalProperties: true },
                  pods: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'string' },
                        status: { type: 'string' },
                        promotedGeneration: { type: ['integer', 'null'] },
                        promoted: { type: 'boolean' }
                      },
                      required: ['id', 'status', 'promoted'],
                      additionalProperties: false
                    }
                  }
                },
                required: ['versionLabel', 'status', 'pods'],
                additionalProperties: false
              }
            }
          },
          required: ['orchestrated', 'versions'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const applicationId = req.params.id
      req.assertCan('app:read', applicationId)

      const application = await app.getApplicationById(applicationId)
      if (application === null) {
        throw new errors.ApplicationNotFound(applicationId)
      }

      return app.describeDurableObjects(applicationId, { req, logger: req.log })
    }
  })

  // What the pages of the objects read: see plugins/durable-objects.js. One pod
  // is asked at every request, whatever the number of the pods: nothing is
  // stored.

  const page = {
    // The start of a name, or a whole ID
    search: { type: 'string', maxLength: 512 },
    offset: { type: 'integer', minimum: 0, default: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 }
  }

  async function assertApplication (req) {
    const applicationId = req.params.id
    req.assertCan('app:read', applicationId)

    const application = await app.getApplicationById(applicationId)
    if (application === null) {
      throw new errors.ApplicationNotFound(applicationId)
    }

    return applicationId
  }

  // A page of the objects of a class, in memory or not, from the index
  app.get('/applications/:id/durable-objects/namespaces/:namespace/objects', {
    logLevel: 'info',
    schema: {
      operationId: 'getApplicationDurableObjectsOfNamespace',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          namespace: { type: 'string' }
        },
        required: ['id', 'namespace']
      },
      querystring: {
        type: 'object',
        properties: {
          // The Lavoratore application exporting the class, when two of the Watt have one with the same name
          service: { type: 'string' },
          inMemory: { type: 'boolean', default: false },
          ...page
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            // ok, unknown_class or unsupported: see listDurableObjectsOfClass
            status: { type: 'string' },
            askedPod: { type: 'string' },
            application: { type: ['string', 'null'] },
            // The objects which match, and those of the class which are in memory
            total: { type: 'integer' },
            inMemory: { type: 'integer' },
            truncated: { type: 'boolean' },
            // False while a live pod does not write the index: its objects are missing or late
            complete: { type: 'boolean' },
            // The offset of the next page, null after the last one
            nextOffset: { type: ['integer', 'null'] },
            objects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  name: { type: ['string', 'null'] },
                  // active, hibernated or idle
                  state: { type: 'string' },
                  podId: { type: ['string', 'null'] },
                  versionLabel: { type: ['string', 'null'] },
                  storageBytes: { type: ['integer', 'null'] },
                  webSockets: { type: 'integer' },
                  activatedAt: { type: ['integer', 'null'] },
                  evictedAt: { type: ['integer', 'null'] }
                },
                required: ['id', 'state'],
                additionalProperties: false
              }
            }
          },
          required: ['status', 'total', 'inMemory', 'truncated', 'complete', 'nextOffset', 'objects'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const applicationId = await assertApplication(req)
      const { service, search, inMemory, offset, limit } = req.query

      return app.listDurableObjectsOfClass(applicationId, { namespace: req.params.namespace, service, search, inMemory, offset, limit }, { req, logger: req.log })
    }
  })

  // The live pods of the Lavoratore applications, with the objects placed on each
  app.get('/applications/:id/durable-objects/members', {
    logLevel: 'info',
    schema: {
      operationId: 'getApplicationDurableObjectsMembers',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            askedPod: { type: 'string' },
            members: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  podId: { type: 'string' },
                  versionLabel: { type: ['string', 'null'] },
                  application: { type: 'string' },
                  placed: { type: 'integer' },
                  inMemory: { type: 'integer' },
                  promoted: { type: 'boolean' },
                  draining: { type: 'boolean' },
                  // The objects it can still take in memory, null without a cap
                  room: { type: ['integer', 'null'] },
                  saturation: { type: ['number', 'null'] },
                  utilization: { type: ['number', 'null'] }
                },
                required: ['podId', 'application', 'placed', 'inMemory', 'promoted', 'draining'],
                additionalProperties: false
              }
            }
          },
          required: ['members'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const applicationId = await assertApplication(req)
      return app.listDurableObjectsMembers(applicationId, { req, logger: req.log })
    }
  })

  // The classes of the Lavoratore applications, with the number of their objects
  app.get('/applications/:id/durable-objects/classes', {
    logLevel: 'info',
    schema: {
      operationId: 'getApplicationDurableObjectsClasses',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' }
        },
        required: ['id']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            askedPod: { type: 'string' },
            supported: { type: 'boolean' },
            complete: { type: 'boolean' },
            classes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  application: { type: 'string' },
                  className: { type: 'string' },
                  internal: { type: 'boolean' },
                  total: { type: ['integer', 'null'] },
                  inMemory: { type: ['integer', 'null'] }
                },
                required: ['application', 'className'],
                additionalProperties: false
              }
            }
          },
          required: ['supported', 'classes'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const applicationId = await assertApplication(req)
      return app.listDurableObjectsClasses(applicationId, { req, logger: req.log })
    }
  })

  // A page of the objects a pod holds, asked to that pod
  app.get('/applications/:id/durable-objects/pods/:podId/objects', {
    logLevel: 'info',
    schema: {
      operationId: 'getApplicationDurableObjectsOfPod',
      params: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          podId: { type: 'string' }
        },
        required: ['id', 'podId']
      },
      querystring: {
        type: 'object',
        properties: {
          namespace: { type: 'string' },
          service: { type: 'string' },
          ...page
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            versionLabel: { type: ['string', 'null'] },
            total: { type: 'integer' },
            truncated: { type: 'boolean' },
            // The Lavoratore applications of the pod which cannot list: their objects are missing
            skipped: { type: 'array', items: { type: 'string' } },
            objects: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  application: { type: ['string', 'null'] },
                  className: { type: 'string' },
                  internal: { type: 'boolean' },
                  id: { type: 'string' },
                  name: { type: ['string', 'null'] },
                  // active, or hibernated
                  state: { type: 'string' },
                  storageBytes: { type: ['integer', 'null'] },
                  webSockets: { type: 'integer' },
                  inflight: { type: 'integer' }
                },
                required: ['className', 'id', 'state'],
                additionalProperties: false
              }
            }
          },
          required: ['total', 'truncated', 'skipped', 'objects'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const applicationId = await assertApplication(req)
      const { namespace, service, search, offset, limit } = req.query

      return app.listDurableObjectsOfPod(applicationId, req.params.podId, { namespace, service, search, offset, limit }, { req, logger: req.log })
    }
  })
}
