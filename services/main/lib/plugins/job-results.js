'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')

// The scheduled job commands ICC sends to a pod are acknowledged as soon as the
// pod accepts them: the job itself can run for far longer than the HTTP request
// which triggered it. The pod reports the execution result later, over the same
// websocket, and it is reconciled here with the cron run record so that cron
// accounts for the execution and not merely for the dispatch.
/** @param {import('fastify').FastifyInstance} fastify */
module.exports = fp(async function (fastify) {
  const cronUrl = fastify.config.PLT_CRON_URL

  fastify.decorate('reportJobExecutionResult', async (metadata, execution) => {
    const cronMessageId = metadata?.cronMessageId
    // Commands not triggered by cron (e.g. a manual run) have no run record.
    if (!cronMessageId) {
      return false
    }

    const payload = {
      success: execution.success !== false,
      result: execution.result ?? null,
      error: execution.error ?? null
    }

    try {
      const { statusCode, body } = await request(`${cronUrl}/messages/${cronMessageId}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        headersTimeout: 5000,
        bodyTimeout: 5000
      })

      if (statusCode !== 200) {
        const error = await body.text()
        fastify.log.error(
          { cronMessageId, statusCode, error },
          'Failed to report the scheduled job execution result'
        )
        return false
      }

      await body.dump()
      fastify.log.info(
        { cronMessageId, success: payload.success },
        'Reported the scheduled job execution result'
      )
      return true
    } catch (err) {
      fastify.log.error({ err, cronMessageId }, 'Failed to report the scheduled job execution result')
      return false
    }
  })
}, {
  name: 'job-results',
  dependencies: ['config']
})
