'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { buildServer, getJobFromName, getJobMessages } = require('../helper')

const APPLICATION_ID = '00000000-0000-0000-0000-000000000001'
const OTHER_APPLICATION_ID = '00000000-0000-0000-0000-000000000002'

function jobPayload (name, overrides = {}) {
  return {
    name,
    callbackUrl: `http://example.com/api/${name}`,
    schedule: '0 */2 * * *',
    method: 'POST',
    maxRetries: 3,
    body: {},
    headers: { 'content-type': 'application/json' },
    ...overrides
  }
}

test('POST /watt-jobs/sync registers the reported jobs', async (t) => {
  const server = await buildServer(t)

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-1'), jobPayload('sync-job-2')]
    }
  })

  assert.equal(res.statusCode, 200)
  const result = JSON.parse(res.body)

  assert.equal(result.applicationId, APPLICATION_ID)
  assert.equal(result.synced.length, 2)
  assert.deepEqual(result.paused, [])

  const dbJob = await getJobFromName('sync-job-1')
  assert.equal(dbJob.job_type, 'WATT')
  assert.equal(dbJob.application_id, APPLICATION_ID)
  assert.equal(dbJob.paused, false)
})

test('POST /watt-jobs/sync is idempotent and updates changed jobs', async (t) => {
  const server = await buildServer(t)

  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-update')]
    }
  })

  const first = await getJobFromName('sync-job-update')

  // Sync again without changes
  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-update')]
    }
  })

  const unchanged = await getJobFromName('sync-job-update')
  assert.equal(unchanged.updated_at.getTime(), first.updated_at.getTime())

  // Sync with a changed schedule
  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-update', { schedule: '0 */4 * * *' })]
    }
  })

  assert.equal(res.statusCode, 200)
  const updated = await getJobFromName('sync-job-update')
  assert.equal(updated.schedule, '0 */4 * * *')
})

test('POST /watt-jobs/sync pauses the jobs which are no longer reported', async (t) => {
  const server = await buildServer(t)

  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-kept'), jobPayload('sync-job-removed')]
    }
  })

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-kept')]
    }
  })

  assert.equal(res.statusCode, 200)
  const result = JSON.parse(res.body)
  assert.deepEqual(result.paused, ['sync-job-removed'])

  const removed = await getJobFromName('sync-job-removed')
  assert.equal(removed.paused, true)

  const kept = await getJobFromName('sync-job-kept')
  assert.equal(kept.paused, false)
})

test('POST /watt-jobs/sync resumes a reported job which was paused', async (t) => {
  const server = await buildServer(t)
  const job = jobPayload('sync-job-returned')

  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: { applicationId: APPLICATION_ID, jobs: [job] }
  })
  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: { applicationId: APPLICATION_ID, jobs: [] }
  })

  assert.equal((await getJobFromName(job.name)).paused, true)
  assert.equal((await getJobMessages(job.name)).filter(message => message.deleted_at === null).length, 0)

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: { applicationId: APPLICATION_ID, jobs: [job] }
  })

  assert.equal(res.statusCode, 200)
  assert.equal((await getJobFromName(job.name)).paused, false)
  assert.equal((await getJobMessages(job.name)).filter(message => message.deleted_at === null).length, 1)
})

test('POST /watt-jobs/sync serializes concurrent reports', async (t) => {
  const server = await buildServer(t)
  const payload = {
    applicationId: APPLICATION_ID,
    jobs: [jobPayload('sync-job-concurrent')]
  }

  const responses = await Promise.all([
    server.inject({ method: 'POST', url: '/watt-jobs/sync', payload }),
    server.inject({ method: 'POST', url: '/watt-jobs/sync', payload })
  ])

  assert.deepEqual(responses.map(res => res.statusCode), [200, 200])
  const jobs = await server.platformatic.entities.job.find({
    where: {
      name: { eq: 'sync-job-concurrent' },
      jobType: { eq: 'WATT' },
      applicationId: { eq: APPLICATION_ID }
    }
  })
  assert.equal(jobs.length, 1)
  assert.equal((await getJobMessages('sync-job-concurrent')).length, 1)
})

test('POST /watt-jobs/sync serializes with legacy direct registration', async (t) => {
  const server = await buildServer(t)
  const job = jobPayload('sync-job-mixed')

  const responses = await Promise.all([
    server.inject({
      method: 'POST',
      url: '/watt-jobs/sync',
      payload: { applicationId: APPLICATION_ID, jobs: [job] }
    }),
    server.inject({
      method: 'PUT',
      url: '/watt-jobs',
      payload: { ...job, applicationId: APPLICATION_ID }
    })
  ])

  assert.deepEqual(responses.map(res => res.statusCode), [200, 200])
  const jobs = await server.platformatic.entities.job.find({
    where: {
      name: { eq: job.name },
      jobType: { eq: 'WATT' },
      applicationId: { eq: APPLICATION_ID }
    }
  })
  assert.equal(jobs.length, 1)
  assert.equal((await getJobMessages(job.name)).filter(message => message.deleted_at === null).length, 1)
})

test('POST /watt-jobs/sync does not touch the jobs of other applications', async (t) => {
  const server = await buildServer(t)

  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: OTHER_APPLICATION_ID,
      jobs: [jobPayload('sync-job-other-app')]
    }
  })

  await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: APPLICATION_ID,
      jobs: [jobPayload('sync-job-this-app')]
    }
  })

  const other = await getJobFromName('sync-job-other-app')
  assert.equal(other.paused, false)
})

test('POST /watt-jobs/sync validates the payload', async (t) => {
  const server = await buildServer(t)

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: { jobs: [] }
  })

  assert.equal(res.statusCode, 400)
})
