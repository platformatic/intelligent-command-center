/// <reference path="../global.d.ts" />

'use strict'

const { STATUS_CODES } = require('node:http')
const fp = require('fastify-plugin')
const errors = require('../plugins/errors')

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  app.addSchema({
    $id: 'applicationInstanceConfig',
    type: 'object',
    properties: {
      resources: {
        type: 'object',
        properties: {
          threads: { type: 'integer' },
          heap: { type: 'integer' },
          services: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                heap: { type: 'integer' },
                threads: { type: 'integer' }
              },
              additionalProperties: false
            }
          }
        }
      },
      httpCacheConfig: {
        type: 'object',
        nullable: true,
        additionalProperties: true
      }
    }
  })

  app.post('/pods/:podId/instance', {
    logLevel: 'info',
    schema: {
      operationId: 'initApplicationInstance',
      params: {
        type: 'object',
        properties: {
          podId: { type: 'string' }
        },
        required: ['podId']
      },
      body: {
        type: 'object',
        properties: {
          applicationName: { type: 'string' },
          apiVersion: { type: 'string', enum: ['v2', 'v3'], default: 'v2' },
          // The deployment id this pod's assets were BUILT with (the runtime's
          // PLT_DEPLOYMENT_ID, which survives in the image ENV). Only the pod
          // can report it: the build happens in CI before the image exists, so
          // ICC never sees the build arg. It is what tells ICC whether this
          // version can be pinned by `?dpl` -- see migration 006.
          buildDeploymentId: { type: 'string' }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            applicationId: { type: 'string' },
            applicationName: { type: 'string' },
            deploymentVersion: { type: 'string' },
            ports: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  port: { type: ['integer', 'null'] },
                  targetPort: { type: 'integer' }
                },
                required: ['port', 'targetPort']
              }
            },
            config: { $ref: 'applicationInstanceConfig' },
            enableOpenTelemetry: { type: 'boolean' },
            enableSlicerInterceptor: { type: 'boolean' },
            enableTrafficInterceptor: { type: 'boolean' },
            httpCache: {
              type: 'object',
              properties: {
                clientOpts: {
                  type: 'object',
                  nullable: true,
                  properties: {
                    host: { type: 'string' },
                    port: { type: 'number' },
                    username: { type: 'string' },
                    password: { type: 'string' },
                    keyPrefix: { type: 'string' }
                  },
                  required: [
                    'host',
                    'port',
                    'username',
                    'password',
                    'keyPrefix'
                  ],
                  additionalProperties: false
                }
              }
            },
            iccServices: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                properties: {
                  url: { type: 'string' }
                },
                required: ['url'],
                additionalProperties: false
              }
            },
            scaler: {
              type: 'object',
              properties: {
                version: { type: 'string', enum: ['v1', 'v2'] }
              },
              required: ['version'],
              additionalProperties: false
            },
            scheduler: {
              type: 'object',
              properties: {
                mode: { type: 'string', enum: ['local', 'external'] }
              },
              required: ['mode'],
              additionalProperties: false
            },
            // What ICC knows of the deployment when the pod starts, for its
            // applications: watt-extra gives it to them as it is, and each
            // reads what it needs. For the pods of a version under skew
            // protection: a staged pod receives no Durable Objects until ICC
            // promotes it, see plugins/durable-objects.js
            context: {
              type: 'object',
              properties: {
                version: {
                  type: 'object',
                  properties: {
                    staged: { type: 'boolean' }
                  },
                  required: ['staged'],
                  additionalProperties: true
                }
              },
              additionalProperties: true
            },
            // The same for a watt-extra which predates the context
            durableObjects: {
              type: 'object',
              properties: {
                staged: { type: 'boolean' }
              },
              required: ['staged'],
              additionalProperties: false
            }
          },
          required: [
            'applicationId',
            'applicationName',
            'config',
            'httpCache',
            'iccServices'
          ],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { machineId, namespace } = authMachineRequest(req.params.podId, req.context)
      const { applicationName, apiVersion = 'v2', buildDeploymentId = null } = req.body

      const logger = req.log.child({ machineId })
      const ctx = { req, logger }

      let registration

      try {
        registration = await app.initApplicationInstance(
          applicationName,
          machineId,
          namespace,
          apiVersion,
          ctx,
          { buildDeploymentId }
        )
      } catch (err) {
        // A pod which is refused is part of no accepted version: when ICC
        // orchestrates Durable Objects, the refusal carries the context of a
        // staged version, which Watt-extra gives to the applications of the
        // pod, so that it receives no objects (see docs/durable-objects.md).
        // Failures of ICC itself say nothing.
        const context = app.refusalContext?.(err)
        if (!context) throw err

        return reply.code(err.statusCode).send({
          statusCode: err.statusCode,
          code: err.code,
          error: STATUS_CODES[err.statusCode],
          message: err.message,
          context,
          // For a watt-extra which predates the context
          ...(app.legacyDurableObjects?.(context) ? { durableObjects: app.legacyDurableObjects(context) } : {})
        })
      }

      const { application, ...instanceConfig } = registration

      return {
        applicationId: application.id,
        applicationName: application.name,
        scheduler: app.getSchedulerConfig(),
        ...instanceConfig
      }
    }
  })

  app.post('/pods/:id/instance/status', {
    logLevel: 'info',
    schema: {
      operationId: 'saveApplicationInstanceStatus',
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
          status: { type: 'string' }
        },
        required: ['status'],
        additionalProperties: false
      }
    },
    handler: async (req) => {
      const { machineId, namespace } = authMachineRequest(req.params.id, req.context)

      const instance = await app.getInstanceByMachineId(machineId, namespace)
      if (instance === null) {
        throw new errors.InstanceNotFound(machineId)
      }

      const { status } = req.body

      const logger = req.log.child({
        applicationId: instance.applicationId,
        machineId
      })

      const ctx = { req, logger }

      await app.saveApplicationInstanceStatus(instance, status, ctx)

      // A pod which connects, or connects again, receives the state of its
      // version with Durable Objects: the promotion it may have missed
      if (status === 'running' && app.reconcileDurableObjectsPod) {
        app.reconcileDurableObjectsPod(instance, ctx).catch(err => {
          logger.error({ err }, 'cannot reconcile the Durable Objects state of the pod')
        })
      }

      return {}
    }
  })

  app.post('/pods/:id/instance/state', {
    logLevel: 'info',
    schema: {
      operationId: 'saveApplicationInstanceState',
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
          metadata: {
            type: 'object',
            properties: {
              platformaticVersion: { type: 'string' }
            },
            required: ['platformaticVersion']
          },
          services: { type: 'array', items: { type: 'object' } },
          scheduler: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                cron: { type: 'string' },
                callbackUrl: { type: 'string', nullable: true },
                method: { type: 'string', nullable: true },
                headers: { type: 'object', nullable: true },
                body: {},
                maxRetries: { type: 'number', nullable: true },
                source: { type: 'string', enum: ['config', 'application'] },
                applicationId: { type: 'string', nullable: true },
                scheduleId: { type: 'string', nullable: true },
                tasks: {
                  type: 'array',
                  items: { type: 'string' },
                  nullable: true
                },
                paused: { type: 'boolean', nullable: true },
                lastExecutedAt: { type: 'string', nullable: true },
                lastStatus: { type: 'string', enum: ['success', 'failed'], nullable: true },
                nextRunAt: { type: 'string', nullable: true }
              },
              required: ['name', 'cron'],
              additionalProperties: true
            }
          }
        },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const { machineId, namespace } = authMachineRequest(req.params.id, req.context)

      const instance = await app.getInstanceByMachineId(machineId, namespace)
      if (instance === null) {
        throw new errors.InstanceNotFound(machineId)
      }

      const { metadata, services, scheduler } = req.body

      const logger = req.log.child({
        applicationId: instance.applicationId,
        machineId
      })

      const ctx = { req, logger }

      await app.saveApplicationInstanceState(
        instance,
        { metadata, services },
        ctx
      )

      // The state says whether the pod runs Durable Objects: the promotion of
      // its version, if any, can be delivered now
      if (app.reconcileDurableObjectsPod) {
        app.reconcileDurableObjectsPod(instance, ctx).catch(err => {
          logger.error({ err }, 'cannot reconcile the Durable Objects state of the pod')
        })
      }

      // Register/coordinate the cron jobs detected in the watt runtime.
      // Failures must not prevent the state from being saved.
      try {
        await app.syncApplicationSchedulerJobs(instance, scheduler, ctx)
      } catch (err) {
        logger.error({ err }, 'Failed to sync watt scheduler jobs')
      }

      return {}
    }
  })

  function authMachineRequest (machineId, machineCtx) {
    if (!machineCtx) {
      throw new errors.MissingMachineAuthContext(machineId)
    }

    const authMachineId = machineCtx.machineId
    if (!authMachineId || machineId !== authMachineId) {
      throw new errors.MachineIdNotAuthorized(machineId, authMachineId)
    }

    const namespace = machineCtx.namespace
    if (!namespace) {
      throw new errors.MachineNamespaceNotFound(machineId)
    }

    return { machineId, namespace }
  }
})
