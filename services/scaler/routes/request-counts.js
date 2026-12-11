'use strict'

const {
  INVALID_REQUEST_COUNTS_RANGE,
  MISSING_MACHINE_CONTEXT,
  MISSING_MACHINE_ID,
  SIGNAL_SCALER_EXECUTOR_NOT_INITIALIZED
} = require('../lib/errors')

// Pods (watt-extra) send the requests each worker received in [from, to], with the application's
// entrypoint services. The requests per second are computed by the next processing run.
module.exports = async function (app) {
  app.post('/request-counts', {
    schema: {
      body: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          runtimeId: { type: 'string' },
          entrypoints: { type: 'array', items: { type: 'string' } },
          from: { type: 'integer' },
          to: { type: 'integer' },
          requests: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                serviceId: { type: 'string' },
                workerId: { type: 'integer' },
                requests: { type: 'number', minimum: 0 }
              },
              required: ['serviceId', 'workerId', 'requests']
            }
          }
        },
        required: ['applicationId', 'runtimeId', 'entrypoints', 'from', 'to', 'requests']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            success: { type: 'boolean' }
          }
        }
      }
    },
    handler: async (req, reply) => {
      const algorithmVersion = req.server.env.PLT_SCALER_ALGORITHM_VERSION

      if (algorithmVersion !== 'v2') {
        return reply.code(400).send({
          error: 'POST /request-counts is only available with algorithm version v2',
          currentVersion: algorithmVersion
        })
      }

      const machineCtx = req.context
      if (!machineCtx) {
        throw new MISSING_MACHINE_CONTEXT()
      }

      const podId = machineCtx.machineId
      const namespace = machineCtx.namespace

      if (!podId) {
        throw new MISSING_MACHINE_ID()
      }

      if (!app.signalScalerExecutor) {
        throw new SIGNAL_SCALER_EXECUTOR_NOT_INITIALIZED()
      }

      const { applicationId, runtimeId, entrypoints, from, to, requests } = req.body
      if (to <= from) {
        throw new INVALID_REQUEST_COUNTS_RANGE(to, from)
      }

      await app.signalScalerExecutor.processRequestCounts({
        applicationId,
        podId,
        namespace,
        runtimeId,
        entrypoints,
        from,
        to,
        workerRequests: requests
      })

      return { success: true }
    }
  })
}
