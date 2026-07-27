/// <reference path="../global.d.ts" />

'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')

// Coordinates the cron jobs defined inside watt applications (both the runtime
// `scheduler` configuration and application-level schedulers like Nitro
// scheduled tasks). When a watt runtime reports its state, the detected jobs
// are registered in the cron service central jobs table, which then triggers
// their execution on a single pod at a time (through the "main" service
// command bus), avoiding the concurrent executions that would happen if every
// pod ran its local scheduler.
/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_CRON_COORDINATION
  const cronUrl = app.env.PLT_CRON_URL
  const mainUrl = app.env.PLT_MAIN_SERVICE_URL
  const iccSessionSecret = app.env.PLT_ICC_SESSION_SECRET

  // Returned to pods when they register: when the coordination is enabled the
  // pod must not trigger its scheduled jobs locally, ICC will trigger them.
  app.decorate('getSchedulerConfig', () => {
    return { mode: enabled ? 'external' : 'local' }
  })

  app.decorate('syncApplicationSchedulerJobs', async (instance, scheduler, ctx) => {
    // An undefined scheduler means the runtime does not report scheduler
    // information (older connector): do not touch the registered jobs.
    if (!Array.isArray(scheduler)) {
      return null
    }

    const applicationId = instance.applicationId

    // When coordination is disabled, an empty inventory pauses any jobs ICC
    // previously coordinated before the pods resume their local schedulers.
    let jobs = []
    if (enabled) {
      jobs = scheduler.map((job) => ({
        name: job.name,
        schedule: job.cron,
        callbackUrl: `${mainUrl}/api/applications/${applicationId}/scheduler/run`,
        method: 'POST',
        maxRetries: job.maxRetries ?? 3,
        headers: {
          'content-type': 'application/json',
          'x-plt-icc-session-secret': iccSessionSecret
        },
        body: {
          name: job.name,
          // New runtimes execute by name. These fields keep configured jobs
          // executable through watt-extra's fallback for older runtimes.
          callbackUrl: job.callbackUrl ?? null,
          method: job.method ?? 'GET',
          headers: job.headers ?? {},
          body: job.body ?? {},
          source: job.source ?? 'config'
        }
      }))
    }

    ctx.logger.info(
      { applicationId, jobs: jobs.map((job) => job.name) },
      'Syncing watt scheduler jobs with the cron service'
    )

    const { statusCode, body } = await request(`${cronUrl}/watt-jobs/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, jobs }),
      headersTimeout: 5000,
      bodyTimeout: 5000
    })

    if (statusCode !== 200) {
      const error = await body.text()
      ctx.logger.error(
        { applicationId, statusCode, error },
        'Failed to sync watt scheduler jobs with the cron service'
      )
      return null
    }

    return body.json()
  })
}, {
  name: 'scheduler-coordination',
  dependencies: ['env']
})
