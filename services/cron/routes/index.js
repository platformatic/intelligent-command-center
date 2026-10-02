'use strict'

const errors = require('../lib/errors')

module.exports = async function (app) {
  // ICC system jobs. Every user can read their schedule (Settings > System
  // jobs); only super-admins change it.
  app.get('/icc-jobs/:name', {
    handler: async (request) => {
      request.assertCan('system:read')
      const { name } = request.params
      return app.iccJobAPIs.getICCJob(name)
    }
  })

  app.get('/icc-jobs', {
    handler: async (request) => {
      request.assertCan('system:read')
      return app.iccJobAPIs.getICCJobs()
    }
  })

  // change the schedule of a icc-job. set the schedule to null to pause the job
  app.put('/icc-jobs/:name', {
    schema: {
      body: {
        type: 'object',
        properties: {
          schedule: { type: 'string', nullable: true }
        },
        required: ['schedule']
      }
    },
    handler: async (request) => {
      request.assertCan('system:write')
      const { name } = request.params
      const { schedule } = request.body
      return app.iccJobAPIs.changeICCJobSchedule(name, schedule)
    }
  })

  // Change the schedule of multiple icc-jobs
  app.put('/icc-jobs', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: { type: 'string' }
      }
    },
    handler: async (request) => {
      request.assertCan('system:write')
      const names = Object.keys(request.body)
      const updates = []
      for (const name of names) {
        updates.push(app.iccJobAPIs.changeICCJobSchedule(name, request.body[name]))
      }
      await Promise.all(updates)
      return app.iccJobAPIs.getICCJobs()
    }
  })

  app.get('/jobs/:id/run', {
    handler: async (request) => {
      const { id } = request.params
      await app.jobPermissions.assertCanWriteJob(request, Number(id))
      app.log.info({ id }, 'Triggered schedule manually')
      return app.runNow(Number(id))
    }
  })

  app.get('/jobs/:id/pause', {
    handler: async (request) => {
      const { id } = request.params
      await app.jobPermissions.assertCanWriteJob(request, Number(id))
      app.log.info({ id }, 'Pausing job')
      return app.pause(Number(id))
    }
  })

  app.get('/jobs/:id/resume', {
    handler: async (request) => {
      const { id } = request.params
      await app.jobPermissions.assertCanWriteJob(request, Number(id))
      app.log.info({ id }, 'Resuming job')
      return app.resume(Number(id))
    }
  })

  app.get('/messages/:id/cancel', {
    handler: async (request) => {
      const { id } = request.params
      await app.jobPermissions.assertCanWriteMessage(request, Number(id))
      app.log.info({ id }, 'Cancel retrying message')
      return app.cancelRetryingMessage(Number(id))
    }
  })

  // Reports the result of a run whose callback only acknowledged the dispatch.
  // Keyed by the run record, so a duplicated execution is recorded once.
  app.post('/messages/:id/result', {
    schema: {
      params: {
        type: 'object',
        properties: {
          id: { type: 'integer' }
        },
        required: ['id']
      },
      body: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          result: {},
          error: { type: 'object', additionalProperties: true, nullable: true }
        },
        required: ['success']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            messageId: { type: 'integer' },
            recorded: { type: 'boolean' },
            retryScheduled: { type: 'boolean' }
          }
        }
      }
    },
    handler: async (request) => {
      const { id } = request.params
      const { success, result, error } = request.body
      app.log.info({ messageId: id, success }, 'Received a job execution result')
      return app.recordJobResult(id, { success, result, error })
    }
  })

  app.put('/watt-jobs', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          callbackUrl: { type: 'string' },
          schedule: { type: 'string' },
          method: { type: 'string', nullable: true },
          maxRetries: { type: 'number', nullable: true },
          body: {},
          headers: { type: 'object', nullable: true },
          applicationId: { type: 'string', nullable: true }
        },
        required: ['schedule']
      }
    },
    handler: async (request) => {
      const job = request.body
      return app.wattJobAPIs.saveWattJob(job)
    }
  })

  // Bulk-synchronize the cron jobs detected in a watt application with the
  // central jobs table. Called by the control-plane when a watt runtime
  // reports its state.
  app.post('/watt-jobs/sync', {
    schema: {
      body: {
        type: 'object',
        properties: {
          applicationId: { type: 'string' },
          jobs: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                schedule: { type: 'string' },
                callbackUrl: { type: 'string' },
                method: { type: 'string', nullable: true },
                maxRetries: { type: 'number', nullable: true },
                body: {},
                headers: { type: 'object', nullable: true },
                paused: { type: 'boolean', nullable: true }
              },
              required: ['name', 'schedule', 'callbackUrl']
            }
          }
        },
        required: ['applicationId', 'jobs']
      }
    },
    handler: async (request) => {
      const { applicationId, jobs } = request.body

      // Never (re)create jobs for an application that has been archived:
      // scheduling is the one thing that would keep running on its own.
      if (!await app.isApplicationActive(applicationId)) {
        throw new errors.ApplicationNotActiveError(applicationId)
      }

      return app.wattJobAPIs.syncWattJobs({ applicationId, jobs })
    }
  })
}
