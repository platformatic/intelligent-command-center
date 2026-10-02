'use strict'

const errors = require('../lib/errors')

module.exports = async function (app) {
  app.addContentTypeParser(
    'application/octet-stream',
    function (request, payload, done) {
      const chunks = []
      payload.on('data', chunk => chunks.push(chunk))
      payload.on('end', () => {
        done(null, Buffer.concat(chunks))
      })
      payload.on('error', done)
    })

  app.post('/flamegraphs/requests', {
    schema: {
      body: {
        type: 'object',
        properties: {
          type: { type: 'string', default: 'cpu' },
          applicationId: { type: 'string' },
          podId: { type: 'string' },
          serviceIds: {
            type: 'array',
            items: { type: 'string' }
          }
        },
        required: ['applicationId', 'serviceIds', 'type']
      }
    },
    handler: async (req) => {
      const { applicationId, serviceIds, type, podId } = req.body
      // A requested pod must belong to this application (checked below)
      req.assertCan('app:write', applicationId)
      app.log.info({ applicationId, serviceIds, type, podId }, 'requesting flamegraph')

      const instance = await app.getApplicationInstances(applicationId)

      // PodIds sorced from oldest to newest
      // The chance that profiler is already enabled on older pod is higher
      // The control-plane instance identifies the replica as machineId
      // (pod in K8s, task in ECS)
      let podIds = instance
        .sort((a, b) => a.createdAt - b.createdAt)
        .map(i => i.machineId)

      // The live provider state is authoritative when available: the
      // instances table can retain rows for dead pods and miss live ones
      // whose registration was lost. Registrations only contribute the
      // oldest-first ordering; the instances table is trusted alone only
      // when the live state cannot be resolved.
      const liveMachineIds = await app.getApplicationLiveMachineIds(applicationId)
      if (liveMachineIds !== null) {
        podIds = podIds.filter((machineId) => liveMachineIds.includes(machineId))
        for (const machineId of liveMachineIds) {
          if (!podIds.includes(machineId)) {
            podIds.push(machineId)
          }
        }
      }

      if (podIds.length === 0) {
        throw new Error('No instances found for application')
      }

      const command = type === 'cpu'
        ? 'trigger-flamegraph'
        : 'trigger-heapprofile'

      // When a specific pod is requested, target exactly that pod and fail
      // loudly instead of falling back to another one
      if (podId) {
        if (!podIds.includes(podId)) {
          throw new errors.INSTANCE_NOT_FOUND(podId)
        }
        app.log.info({ podId, command }, 'sending command to pod')
        await app.sendPodCommand(podId, command, { serviceIds })
        return { success: true }
      }

      for (const targetPodId of podIds) {
        try {
          app.log.info({ podId: targetPodId, command }, 'sending command to pod')
          await app.sendPodCommand(targetPodId, command, { serviceIds })
          return { success: true }
        } catch (err) {
          app.log.error(
            { err, podId: targetPodId, command },
            'Failed to start profling on pod. Trying next one'
          )
        }
      }

      return { success: false }
    }
  })

  app.post('/applications/:applicationId/pods/:podId/profiling', {
    schema: {
      params: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          podId: { type: 'string' }
        },
        required: ['applicationId', 'podId']
      },
      body: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          types: {
            type: 'array',
            items: { type: 'string', enum: ['cpu', 'heap'] },
            default: ['cpu', 'heap']
          }
        },
        required: ['enabled']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            enabled: { type: 'boolean' }
          }
        }
      }
    },
    handler: async (req) => {
      const { applicationId, podId } = req.params
      req.assertCan('app:write', applicationId)
      const { enabled, types } = req.body
      app.log.info({ applicationId, podId, enabled, types }, 'toggling profiling on pod')

      // The live provider state is authoritative when available: a stale
      // registration must not make a dead pod addressable, and a lost
      // registration must not make a live pod untouchable. The instances
      // table is consulted only when the live state cannot be resolved.
      const liveMachineIds = await app.getApplicationLiveMachineIds(applicationId)
      let known
      if (liveMachineIds !== null) {
        known = liveMachineIds.includes(podId)
      } else {
        const instances = await app.getApplicationInstances(applicationId)
        known = instances.some((i) => i.machineId === podId)
      }
      if (!known) {
        throw new errors.INSTANCE_NOT_FOUND(podId)
      }

      const command = enabled ? 'start-profiling' : 'stop-profiling'
      // No fallback to another pod: a toggle which cannot reach its pod
      // must fail, not land somewhere else
      await app.sendPodCommand(podId, command, { types })

      await app.saveDesiredProfilingState(applicationId, podId, { enabled, types })

      await app.emitUpdate('icc', {
        topic: 'ui-updates/flamegraphs',
        type: 'profiling-state-requested',
        data: { applicationId, podId, enabled, types }
      }).catch((err) => {
        app.log.error({ err }, 'Failed to send notification to ui')
      })

      return { success: true, enabled }
    }
  })

  app.get('/flamegraphs', {
    schema: {
      query: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          limit: { type: 'integer', default: 15, minimum: 1, maximum: 500 },
          offset: { type: 'integer', default: 0, minimum: 0 }
        }
      },
      response: {
        200: {
          type: 'object',
          properties: {
            flamegraphs: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  applicationId: { type: 'string' },
                  serviceId: { type: 'string' },
                  podId: { type: 'string' },
                  type: { type: 'string' },
                  alertsCount: { type: 'number' },
                  createdAt: { type: 'string' }
                }
              }
            },
            total: { type: 'integer' }
          }
        }
      }
    },
    handler: async (req) => {
      const { applicationId, limit, offset } = req.query
      app.log.debug({ applicationId, limit, offset }, 'fetching flamegraphs')

      // The list is scoped to one application: a user who cannot see it gets
      // an empty list
      if (!req.can('app:read', applicationId)) {
        return { flamegraphs: [], total: 0 }
      }

      return app.getApplicationFlamegraphs(applicationId, { limit, offset })
    }
  })

  app.post('/pods/:podId/services/:serviceId/flamegraph', {
    schema: {
      params: {
        type: 'object',
        properties: {
          podId: { type: 'string' },
          serviceId: { type: 'string' }
        },
        required: ['podId', 'serviceId']
      },
      querystring: {
        type: 'object',
        properties: {
          alertId: { type: 'string' },
          profileType: { type: 'string', enum: ['cpu', 'heap'], default: 'cpu' }
        }
      }
    },
    handler: async (req) => {
      const machineCtx = req.context
      if (!machineCtx) {
        throw new Error('Missing machine context')
      }
      const namespace = machineCtx.namespace

      const { podId, serviceId } = req.params
      const { alertId, profileType = 'cpu' } = req.query
      const flamegraph = req.body

      const instance = await app.getInstanceByMachineId(podId, namespace)
      if (instance === null) {
        throw new errors.INSTANCE_NOT_FOUND(podId)
      }

      app.log.debug({
        serviceId,
        podId,
        alertId,
        profileType,
        flamegraphSize: flamegraph?.length
      }, 'received flamegraph')

      const applicationId = instance.applicationId
      const input = {
        applicationId,
        serviceId,
        podId,
        flamegraph,
        profileType
      }

      const result = await app.platformatic.entities.flamegraph.save({
        input,
        fields: ['id', 'createdAt']
      })

      // If alertId is provided, update the alert to link to this flamegraph
      if (alertId) {
        await app.platformatic.entities.alert.save({
          input: { id: alertId, flamegraphId: result.id },
          fields: ['id']
        })
      }

      await app.emitUpdate('icc', {
        topic: 'ui-updates/flamegraphs',
        type: 'flamegraph-created',
        applicationId,
        data: {
          id: result.id,
          applicationId,
          serviceId,
          podId,
          type: profileType,
          alertsCount: alertId ? 1 : 0,
          createdAt: result.createdAt
        }
      }).catch((err) => {
        app.log.error({ err }, 'Failed to send notification to ui')
      })

      return result
    }
  })

  app.post('/flamegraphs/:flamegraphId/alerts', {
    schema: {
      params: {
        type: 'object',
        properties: {
          flamegraphId: { type: 'string', format: 'uuid' }
        },
        required: ['flamegraphId']
      },
      body: {
        type: 'object',
        properties: {
          alertIds: {
            type: 'array',
            items: { type: 'string', format: 'uuid' },
            minItems: 1
          }
        },
        required: ['alertIds']
      }
    },
    handler: async (req) => {
      const { flamegraphId } = req.params
      const { alertIds } = req.body

      // Verify flamegraph exists
      const flamegraphs = await app.platformatic.entities.flamegraph.find({
        where: { id: { eq: flamegraphId } },
        fields: ['id']
      })
      if (flamegraphs.length === 0) {
        throw new errors.FLAMEGRAPH_NOT_FOUND(flamegraphId)
      }

      // Link all alerts to the flamegraph
      await app.platformatic.entities.alert.updateMany({
        where: {
          id: { in: alertIds }
        },
        input: { flamegraphId }
      })
    }
  })

  app.get('/flamegraphs/:id/download', {
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' }
        },
        required: ['id']
      }
    },
    handler: async (req, reply) => {
      const { id } = req.params
      const flamegraphs = await app.platformatic.entities.flamegraph.find({
        where: { id: { eq: id } },
        fields: ['id', 'applicationId', 'serviceId', 'profileType', 'createdAt', 'flamegraph']
      })
      if (flamegraphs.length === 0) {
        throw new errors.FLAMEGRAPH_NOT_FOUND(id)
      }
      req.assertCan('app:read', flamegraphs[0].applicationId)

      const { serviceId, profileType, createdAt, flamegraph } = flamegraphs[0]
      const timestamp = new Date(createdAt).toISOString().replace(/[:.]/g, '-')
      const filename = `flamegraph-${serviceId}-${profileType ?? 'cpu'}-${timestamp}.pb`.replace(/[^\w.-]/g, '_')

      reply.header('content-type', 'application/octet-stream')
      reply.header('content-disposition', `attachment; filename="${filename}"`)
      return Buffer.from(flamegraph)
    }
  })

  app.post('/flamegraphs/states', {
    schema: {
      body: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          podId: { type: 'string' },
          expiresIn: { type: 'number', default: 10 * 1000 },
          states: {
            type: 'array',
            items: { type: 'object' }
          }
        },
        required: ['applicationId', 'podId', 'states']
      }
    },
    handler: async (req) => {
      const machineCtx = req.context
      if (!machineCtx) {
        throw new Error('Missing machine context')
      }

      const { applicationId, podId, expiresIn, states } = req.body
      app.log.debug({ applicationId, podId, expiresIn }, 'saving profiling states')

      await app.saveProfilingStates(applicationId, podId, expiresIn, states)

      // One event per report so the UI converges without polling
      await app.emitUpdate('icc', {
        topic: 'ui-updates/flamegraphs',
        type: 'profiling-state-changed',
        data: { applicationId, podId, states }
      }).catch((err) => {
        app.log.error({ err }, 'Failed to send notification to ui')
      })
    }
  })

  app.get('/flamegraphs/states', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          podId: { type: 'string' }
        },
        required: ['applicationId']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            states: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: true
              }
            },
            desired: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: true
              }
            }
          }
        }
      }
    },
    handler: async (req) => {
      const { applicationId, podId } = req.query
      app.log.debug({ applicationId, podId }, 'fetching profiling states')

      if (!req.can('app:read', applicationId)) {
        return { states: [], desired: [] }
      }

      let [states, desired] = await Promise.all([
        app.getProfilingStates(applicationId),
        app.getDesiredProfilingStates(applicationId)
      ])

      if (podId) {
        states = states.filter((state) => state.podId === podId)
        desired = desired.filter((state) => state.podId === podId)
      }

      return { states, desired }
    }
  })
}
