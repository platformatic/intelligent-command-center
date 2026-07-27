'use strict'

const fp = require('fastify-plugin')

async function plugin (app) {
  // Creates or update a Wattjob
  async function saveWattJob ({
    name,
    callbackUrl,
    schedule,
    method = 'GET',
    maxRetries = 3,
    paused = false,
    body = {},
    headers = {},
    applicationId = null
  }, tx) {
    const { db, entities, sql } = app.platformatic

    if (!tx && applicationId) {
      return db.tx(async (tx) => {
        await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${applicationId}))`)
        return saveWattJob({
          name,
          callbackUrl,
          schedule,
          method,
          maxRetries,
          paused,
          body,
          headers,
          applicationId
        }, tx)
      })
    }

    // get or create the job
    let job = (await entities.job.find({
      where: {
        name: { eq: name },
        jobType: { eq: 'WATT' },
        applicationId: { eq: applicationId }
      },
      tx
    }))?.[0]

    const input = {
      schedule,
      name,
      callbackUrl,
      method,
      maxRetries,
      body,
      headers,
      paused,
      protected: true,
      jobType: 'WATT',
      applicationId
    }

    if (job) {
      // Check if any fields have changed
      const hasChanged =
          schedule !== job.schedule ||
          callbackUrl !== job.callbackUrl ||
          method !== job.method ||
          maxRetries !== job.maxRetries ||
          (typeof body === 'string' ? body : JSON.stringify(body)) !== job.body ||
          JSON.stringify(headers) !== JSON.stringify(job.headers) ||
          paused !== job.paused ||
          applicationId !== job.applicationId

      if (!hasChanged) {
        // If nothing changed, return the existing job without updating
        const messages = await entities.message.find({
          where: {
            jobId: { eq: job.id },
            sentAt: { eq: null }
          },
          tx
        })

        const when = messages[0]?.when

        return {
          name,
          schedule: job.schedule,
          when,
          url: job.callbackUrl,
          method: job.method,
          maxRetries: job.maxRetries,
          paused: job.paused,
          applicationId: job.applicationId,
          jobType: job.jobType,
          updatedAt: job.updatedAt
        }
      }
      input.id = job.id
    }

    job = await entities.job.save({
      input,
      tx
    })
    const jobId = job.id

    const messages = await entities.message.find({
      where: {
        jobId: { eq: jobId },
        sentAt: { eq: null }
      },
      tx
    })

    const when = messages[0]?.when
    return {
      name,
      schedule,
      when,
      url: job.callbackUrl,
      method: job.method,
      maxRetries: job.maxRetries,
      paused: job.paused,
      applicationId: job.applicationId,
      jobType: job.jobType,
      updatedAt: job.updatedAt
    }
  }

  // Synchronizes the WATT jobs of an application with the jobs detected in the
  // watt runtime (runtime scheduler configuration and application-level schedulers,
  // e.g. Nitro scheduled tasks). Jobs are upserted; jobs which are no longer
  // reported by the application are paused (not deleted, to preserve history).
  async function syncWattJobs ({ applicationId, jobs = [] }) {
    const { db, entities, sql } = app.platformatic

    return db.tx(async (tx) => {
      // State reports from multiple pods can arrive together. Serializing by
      // application prevents duplicate jobs and pending messages.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${applicationId}))`)

      const existing = await entities.job.find({
        where: {
          jobType: { eq: 'WATT' },
          applicationId: { eq: applicationId }
        },
        tx
      })

      const synced = []
      for (const job of jobs) {
        synced.push(await saveWattJob({ ...job, applicationId }, tx))
      }

      const reportedNames = new Set(jobs.map((job) => job.name))
      const paused = []
      for (const job of existing) {
        if (!reportedNames.has(job.name) && !job.paused) {
          await entities.message.delete({
            where: {
              jobId: { eq: job.id },
              sentAt: { eq: null }
            },
            tx
          })
          await entities.job.save({
            input: {
              id: job.id,
              paused: true,
              nextRunAt: null
            },
            tx
          })
          paused.push(job.name)
        }
      }

      return { applicationId, synced, paused }
    })
  }

  const wattJobAPIs = {
    saveWattJob,
    syncWattJobs
  }

  app.decorate('wattJobAPIs', wattJobAPIs)
}

module.exports = fp(plugin, {
  name: 'watt-jobs',
  dependencies: ['pg-hooks']
})
