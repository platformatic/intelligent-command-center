'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const {
  startControlPlane,
  generateGeneration,
  generateApplication,
  generateDeployment,
  generateInstance,
  generateMachineHeaders
} = require('./helper')

async function startCronMock (t) {
  const received = []
  const cron = fastify({ keepAliveTimeout: 1 })

  cron.post('/watt-jobs/sync', async (req) => {
    received.push(req.body)
    return { applicationId: req.body.applicationId, synced: [], paused: [] }
  })

  t.after(async () => {
    await cron.close()
  })

  await cron.listen({ port: 0 })
  return { url: `http://localhost:${cron.server.address().port}`, received }
}

function generateFixtures () {
  const generation = generateGeneration()
  const application = generateApplication('scheduler-app')
  const deployment = generateDeployment(application.id)
  const instance = generateInstance(application.id, deployment.id)

  return { generation, application, deployment, instance }
}

const stateBody = (scheduler) => ({
  metadata: { platformaticVersion: '3.0.0' },
  services: [
    {
      id: 'entrypoint',
      type: '@platformatic/nuxt',
      version: '1.0.0',
      entrypoint: true,
      workers: 1
    }
  ],
  scheduler
})

test('should sync the reported scheduler jobs with the cron service', async (t) => {
  const cronMock = await startCronMock(t)
  const { generation, application, deployment, instance } = generateFixtures()

  const controlPlane = await startControlPlane(t, {
    generations: [generation],
    applications: [application],
    deployments: [deployment],
    instances: [instance]
  }, {
    PLT_FEATURE_CRON_COORDINATION: 'true',
    PLT_CRON_URL: cronMock.url,
    PLT_MAIN_SERVICE_URL: 'http://main.plt.local'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${instance.machineId}/instance/state`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(instance.machineId)
    },
    body: stateBody([
      {
        name: 'cleanup',
        cron: '0 * * * *',
        callbackUrl: 'http://service.plt.local/cleanup',
        method: 'POST',
        maxRetries: 5,
        source: 'config'
      },
      {
        name: 'frontend:0',
        cron: '* * * * *',
        source: 'application',
        applicationId: 'frontend',
        scheduleId: '0',
        tasks: ['log'],
        paused: true
      }
    ])
  })

  assert.strictEqual(statusCode, 200, body)
  assert.strictEqual(cronMock.received.length, 1)

  const sync = cronMock.received[0]
  assert.strictEqual(sync.applicationId, application.id)
  assert.strictEqual(sync.jobs.length, 2)

  const [job1, job2] = sync.jobs
  assert.strictEqual(job1.name, 'cleanup')
  assert.strictEqual(job1.schedule, '0 * * * *')
  assert.strictEqual(job1.maxRetries, 5)

  // The execution is routed through the main service command bus
  assert.strictEqual(
    job1.callbackUrl,
    `http://main.plt.local/api/applications/${application.id}/scheduler/run`
  )
  assert.strictEqual(job1.method, 'POST')
  assert.strictEqual(job1.headers['x-plt-icc-session-secret'], 'session-secret')

  // Callback details are retained for watt-extra's older-runtime fallback.
  assert.strictEqual(job1.body.name, 'cleanup')
  assert.strictEqual(job1.body.callbackUrl, 'http://service.plt.local/cleanup')
  assert.strictEqual(job1.body.source, 'config')

  // Current runtimes own application jobs and execute them by name.
  assert.strictEqual(job2.name, 'frontend:0')
  assert.strictEqual(job2.body.name, 'frontend:0')
  assert.strictEqual(job2.body.source, 'application')
  assert.strictEqual(job2.body.callbackUrl, null)
})

test('should not sync when the coordination feature is disabled', async (t) => {
  const cronMock = await startCronMock(t)
  const { generation, application, deployment, instance } = generateFixtures()

  const controlPlane = await startControlPlane(t, {
    generations: [generation],
    applications: [application],
    deployments: [deployment],
    instances: [instance]
  }, {
    PLT_FEATURE_CRON_COORDINATION: 'false',
    PLT_CRON_URL: cronMock.url
  })

  const { statusCode } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${instance.machineId}/instance/state`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(instance.machineId)
    },
    body: stateBody([
      { name: 'cleanup', cron: '0 * * * *', callbackUrl: 'http://service.plt.local/cleanup' }
    ])
  })

  assert.strictEqual(statusCode, 200)
  assert.strictEqual(cronMock.received.length, 1)
  assert.deepStrictEqual(cronMock.received[0], {
    applicationId: application.id,
    jobs: []
  })
  assert.deepStrictEqual(controlPlane.getSchedulerConfig(), { mode: 'local' })
})

test('should not sync when the runtime does not report scheduler information', async (t) => {
  const cronMock = await startCronMock(t)
  const { generation, application, deployment, instance } = generateFixtures()

  const controlPlane = await startControlPlane(t, {
    generations: [generation],
    applications: [application],
    deployments: [deployment],
    instances: [instance]
  }, {
    PLT_FEATURE_CRON_COORDINATION: 'true',
    PLT_CRON_URL: cronMock.url
  })

  const { statusCode } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${instance.machineId}/instance/state`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(instance.machineId)
    },
    body: stateBody(undefined)
  })

  assert.strictEqual(statusCode, 200)
  assert.strictEqual(cronMock.received.length, 0)
  assert.deepStrictEqual(controlPlane.getSchedulerConfig(), { mode: 'external' })
})
