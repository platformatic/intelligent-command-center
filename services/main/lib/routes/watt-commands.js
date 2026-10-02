'use strict'

const { PermissionDeniedError } = require('../../../../lib/errors')

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = async function (fastify, opts) {
  fastify.post('/pods/:podId/command', {
    schema: {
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
          command: {
            type: 'string',
            enum: [
              'trigger-flamegraph',
              'trigger-heapprofile',
              'start-profiling',
              'stop-profiling'
            ]
          },
          params: {
            type: 'object',
            additionalProperties: true
          }
        },
        required: ['command']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: {
              type: 'object',
              additionalProperties: true
            }
          }
        }
      }
    },
    handler: async (request, reply) => {
      const { podId: machineId } = request.params
      const { command, params } = request.body

      // Profiling commands change a running pod: a user needs app:write on
      // the pod's Watt. Internal callers (scaler) carry no user.
      if (request.user) {
        const machine = await fastify.getMachineDetails(machineId)
        if (!machine?.applicationId) {
          throw new PermissionDeniedError('app:write', `pod ${machineId}`)
        }
        request.assertCan('app:write', machine.applicationId)
      }

      try {
        const result = await fastify.executePodCommand(machineId, command, params)
        return {
          success: true,
          message: `Command '${command}' executed for machine ${machineId}`,
          data: result
        }
      } catch (err) {
        fastify.log.error({ err, machineId, command }, 'Failed to execute machine command')
        throw err
      }
    }
  })

  // Triggers a centrally coordinated cron job on exactly one running pod of an
  // application. New runtimes execute the job by name; callback details are
  // retained for watt-extra's fallback on older runtimes.
  fastify.post('/applications/:applicationId/scheduler/run', {
    schema: {
      params: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' }
        },
        required: ['applicationId']
      },
      body: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          callbackUrl: { type: 'string', nullable: true },
          method: { type: 'string', nullable: true },
          headers: { type: 'object', additionalProperties: true, nullable: true },
          body: {},
          source: { type: 'string', enum: ['config', 'application'] }
        },
        required: ['name'],
        additionalProperties: true
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            machineId: { type: 'string' },
            data: {
              type: 'object',
              additionalProperties: true
            }
          }
        }
      }
    },
    handler: async (request, reply) => {
      const { applicationId } = request.params
      request.assertCan('app:write', applicationId)
      const job = request.body
      // Identifies the cron run record. The pod reports the execution result
      // out of band once the job is done, and it is reconciled with this run.
      const cronMessageId = request.headers['x-plt-cron-message-id']

      try {
        const { machineId, ...result } = await fastify.executeApplicationCommand(
          applicationId,
          'run-scheduled-job',
          job,
          { cronMessageId }
        )

        fastify.log.info(
          { applicationId, machineId, job: job.name, cronMessageId },
          'Dispatched scheduled job to pod'
        )

        return { success: true, machineId, data: result }
      } catch (err) {
        fastify.log.error(
          { err, applicationId, job: job.name },
          'Failed to dispatch scheduled job'
        )
        throw err
      }
    }
  })
}
