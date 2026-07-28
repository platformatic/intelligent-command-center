'use strict'

const fp = require('fastify-plugin')
const { computeBackoff } = require('../lib/backoff')
const { MessageNotFoundError } = require('../lib/errors')

// A job callback can only acknowledge that it accepted the work: for watt
// scheduled jobs the callback dispatches the job to a pod and returns as soon
// as the pod has taken the command. The real execution result arrives later,
// out of band, and is reconciled here with the run record (the message row)
// so that a job which threw is accounted as a failure and retried.
async function plugin (app) {
  app.decorate('recordJobResult', async function recordJobResult (messageId, { success, result, error }) {
    const { db, entities } = app.platformatic

    return db.tx(async (tx) => {
      const [message] = await entities.message.find({ where: { id: { eq: messageId } }, tx })
      if (!message) {
        throw new MessageNotFoundError(messageId)
      }

      // Command delivery to the pods is at least once, so the same run can be
      // executed and reported more than once. The first result wins.
      if (message.resultReportedAt) {
        app.log.info({ messageId }, 'Ignoring a duplicate execution result')
        return { messageId: message.id, recorded: false, retryScheduled: false }
      }

      const [job] = await entities.job.find({ where: { id: { eq: message.jobId } }, tx })
      const now = new Date()

      await entities.message.save({
        input: {
          id: message.id,
          resultReportedAt: now,
          resultSuccess: success,
          resultBody: JSON.stringify((success ? result : error) ?? null)
        },
        tx,
        skipUpdateTimer: true
      })

      await entities.job.save({
        input: {
          id: job.id,
          lastRunAt: now,
          status: success ? 'success' : 'failed'
        },
        tx,
        skipUpdateMessage: true
      })

      if (success) {
        return { messageId: message.id, recorded: true, retryScheduled: false }
      }

      // The dispatch of this run already succeeded, so the message is sent and
      // the next occurrence of the cron is scheduled. Retrying the execution
      // means queueing a new run which must not reschedule the cron again.
      const backoff = computeBackoff({ retries: message.retries, maxRetries: job.maxRetries })
      if (!backoff) {
        app.log.warn({ messageId, jobId: job.id }, 'Scheduled job execution failed, no retries left')
        return { messageId: message.id, recorded: true, retryScheduled: false }
      }

      app.log.info({ messageId, jobId: job.id }, 'Scheduled job execution failed, scheduling a retry')
      await entities.message.save({
        input: {
          jobId: job.id,
          when: new Date(now.getTime() + backoff.waitFor),
          retries: backoff.retries,
          method: message.method,
          headers: message.headers,
          body: message.body,
          noReschedule: true
        },
        tx
      })

      return { messageId: message.id, recorded: true, retryScheduled: true }
    })
  })
}

module.exports = fp(plugin, {
  name: 'job-results',
  dependencies: ['pg-hooks']
})
