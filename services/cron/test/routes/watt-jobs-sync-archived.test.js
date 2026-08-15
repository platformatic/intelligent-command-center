'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { buildServer, getJobFromName, startControlPlaneMock } = require('../helper')

const ARCHIVED_APPLICATION_ID = '00000000-0000-0000-0000-0000000000aa'
const ACTIVE_APPLICATION_ID = '00000000-0000-0000-0000-0000000000bb'

function jobPayload (name) {
  return {
    name,
    callbackUrl: `http://example.com/api/${name}`,
    schedule: '0 */2 * * *',
    method: 'POST',
    maxRetries: 3,
    body: {},
    headers: { 'content-type': 'application/json' }
  }
}

test('POST /watt-jobs/sync rejects an archived application', async (t) => {
  const controlPlaneUrl = await startControlPlaneMock(t, {
    archived: [ARCHIVED_APPLICATION_ID]
  })
  const server = await buildServer(t, { PLT_CONTROL_PLANE_URL: controlPlaneUrl })

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: ARCHIVED_APPLICATION_ID,
      jobs: [jobPayload('archived-app-job')]
    }
  })

  assert.equal(res.statusCode, 404)
  assert.equal(JSON.parse(res.body).code, 'PLT_CRON_APPLICATION_NOT_ACTIVE')

  // No job may be created for an archived application: scheduling is the one
  // thing that would keep firing on its own after the archive.
  assert.equal(await getJobFromName('archived-app-job'), undefined)
})

test('POST /watt-jobs/sync still accepts an active application', async (t) => {
  const controlPlaneUrl = await startControlPlaneMock(t, {
    archived: [ARCHIVED_APPLICATION_ID]
  })
  const server = await buildServer(t, { PLT_CONTROL_PLANE_URL: controlPlaneUrl })

  const res = await server.inject({
    method: 'POST',
    url: '/watt-jobs/sync',
    payload: {
      applicationId: ACTIVE_APPLICATION_ID,
      jobs: [jobPayload('active-app-job')]
    }
  })

  assert.equal(res.statusCode, 200)

  const dbJob = await getJobFromName('active-app-job')
  assert.equal(dbJob.application_id, ACTIVE_APPLICATION_ID)
})
