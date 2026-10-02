'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { buildServer } = require('../helper')

const appA = randomUUID()
const appB = randomUUID()

const superAdmin = { id: randomUUID(), role: 'super-admin', grants: { all: 'admin', apps: {} } }
const allAdmin = { id: randomUUID(), role: 'user', grants: { all: 'admin', apps: {} } }
const viewerA = { id: randomUUID(), role: 'user', grants: { all: null, apps: { [appA]: 'viewer' } } }
const adminA = { id: randomUUID(), role: 'user', grants: { all: null, apps: { [appA]: 'admin' } } }
const none = { id: randomUUID(), role: 'user', grants: { all: null, apps: {} } }

// Does not fire during the test.
const schedule = '0 0 * * *'

function as (user) {
  return user ? { 'x-user': JSON.stringify(user) } : {}
}

async function setup (t) {
  const server = await buildServer(t, { PLT_CRON_DISABLE_ICC_JOBS: true })
  await server.ready()
  const { entities } = server.platformatic

  async function createJob (name, applicationId, extra = {}) {
    return entities.job.save({
      input: { name, schedule, callbackUrl: 'http://localhost:4242', method: 'GET', applicationId, ...extra }
    })
  }

  const jobA = await createJob('job-a', appA)
  const jobB = await createJob('job-b', appB)
  const system = await createJob('sync', null, { jobType: 'ICC', protected: true })

  async function messageOf (job) {
    const [message] = await entities.message.find({ where: { jobId: { eq: job.id } } })
    return message
  }

  async function call (user, method, url, body) {
    return server.inject({ method, url, headers: as(user), body })
  }

  return { server, createJob, messageOf, call, jobA, jobB, system }
}

function namesOf (jobs) {
  const names = []
  for (const job of jobs) names.push(job.name)
  return names.sort()
}

test('job reads are filtered by the visible Watts, system jobs by super-admin', async (t) => {
  const { call, messageOf, jobA, jobB, system } = await setup(t)

  const expected = [
    [null, ['job-a', 'job-b', 'sync']],
    [superAdmin, ['job-a', 'job-b', 'sync']],
    [allAdmin, ['job-a', 'job-b']],
    [viewerA, ['job-a']],
    [adminA, ['job-a']],
    [none, []]
  ]
  for (const [user, names] of expected) {
    const res = await call(user, 'GET', '/jobs')
    assert.strictEqual(res.statusCode, 200)
    assert.deepStrictEqual(namesOf(res.json()), names)
  }

  {
    const res = await call(viewerA, 'GET', `/jobs?where.applicationId.eq=${appB}`)
    assert.deepStrictEqual(res.json(), [])
  }
  {
    const res = await call(viewerA, 'GET', `/jobs?where.applicationId.eq=${appA}&totalCount=true`)
    assert.deepStrictEqual(namesOf(res.json()), ['job-a'])
    assert.strictEqual(res.headers['x-total-count'], '1')
  }
  {
    const res = await call(allAdmin, 'GET', '/jobs?totalCount=true')
    assert.strictEqual(res.headers['x-total-count'], '2')
  }

  assert.strictEqual((await call(viewerA, 'GET', `/jobs/${jobA.id}`)).statusCode, 200)
  assert.strictEqual((await call(viewerA, 'GET', `/jobs/${jobB.id}`)).statusCode, 404)
  assert.strictEqual((await call(allAdmin, 'GET', `/jobs/${system.id}`)).statusCode, 404)
  assert.strictEqual((await call(superAdmin, 'GET', `/jobs/${system.id}`)).statusCode, 200)

  const messageA = await messageOf(jobA)
  const messageB = await messageOf(jobB)
  const messageSystem = await messageOf(system)

  {
    const res = await call(viewerA, 'GET', '/messages')
    const ids = []
    for (const message of res.json()) ids.push(String(message.id))
    assert.deepStrictEqual(ids, [messageA.id])
  }
  {
    const res = await call(allAdmin, 'GET', '/messages?totalCount=true')
    assert.strictEqual(res.headers['x-total-count'], '2')
  }
  {
    const res = await call(none, 'GET', '/messages')
    assert.deepStrictEqual(res.json(), [])
  }
  {
    const res = await call(null, 'GET', '/messages')
    assert.strictEqual(res.json().length, 3)
  }
  {
    const res = await call(viewerA, 'GET', `/messages?where.jobId.eq=${jobB.id}`)
    assert.deepStrictEqual(res.json(), [])
  }
  {
    const res = await call(viewerA, 'GET', `/jobs/${jobA.id}/messages`)
    assert.strictEqual(res.json().length, 1)
  }
  {
    const res = await call(viewerA, 'GET', `/jobs/${jobB.id}/messages`)
    assert.notStrictEqual(res.statusCode, 200)
  }
  assert.strictEqual((await call(viewerA, 'GET', `/messages/${messageB.id}`)).statusCode, 404)
  assert.strictEqual((await call(allAdmin, 'GET', `/messages/${messageSystem.id}`)).statusCode, 404)
  assert.strictEqual((await call(viewerA, 'GET', `/messages/${messageA.id}/job`)).statusCode, 200)
  assert.notStrictEqual((await call(viewerA, 'GET', `/messages/${messageB.id}/job`)).statusCode, 200)
})

test('run, pause, resume and cancel need app:write on the job Watt', async (t) => {
  const { call, messageOf, jobA, jobB, system } = await setup(t)

  for (const action of ['run', 'pause', 'resume']) {
    assert.strictEqual((await call(viewerA, 'GET', `/jobs/${jobA.id}/${action}`)).statusCode, 403)
    assert.strictEqual((await call(none, 'GET', `/jobs/${jobA.id}/${action}`)).statusCode, 403)
    assert.strictEqual((await call(adminA, 'GET', `/jobs/${jobB.id}/${action}`)).statusCode, 403)
    assert.strictEqual((await call(allAdmin, 'GET', `/jobs/${system.id}/${action}`)).statusCode, 403)
    assert.strictEqual((await call(adminA, 'GET', `/jobs/${jobA.id}/${action}`)).statusCode, 200)
    assert.strictEqual((await call(allAdmin, 'GET', `/jobs/${jobB.id}/${action}`)).statusCode, 200)
    assert.strictEqual((await call(superAdmin, 'GET', `/jobs/${system.id}/${action}`)).statusCode, 200)
    assert.strictEqual((await call(null, 'GET', `/jobs/${system.id}/${action}`)).statusCode, 200)
  }

  const messageA = await messageOf(jobA)
  const messageSystem = await messageOf(system)
  assert.strictEqual((await call(viewerA, 'GET', `/messages/${messageA.id}/cancel`)).statusCode, 403)
  assert.strictEqual((await call(allAdmin, 'GET', `/messages/${messageSystem.id}/cancel`)).statusCode, 403)
  assert.strictEqual((await call(adminA, 'GET', `/messages/${messageA.id}/cancel`)).statusCode, 200)
  assert.strictEqual((await call(null, 'GET', `/messages/${messageSystem.id}/cancel`)).statusCode, 200)
})

test('generated job writes need app:write on the job Watt', async (t) => {
  const { call, createJob, jobA, jobB } = await setup(t)

  function jobBody (applicationId) {
    const body = { name: `new-${randomUUID()}`, schedule, callbackUrl: 'http://localhost:4242', method: 'GET', maxRetries: 3, paused: false, protected: false, jobType: 'USER' }
    if (applicationId !== undefined) body.applicationId = applicationId
    return body
  }

  // POST /jobs: the Watt comes from the body.
  assert.strictEqual((await call(viewerA, 'POST', '/jobs', jobBody(appA))).statusCode, 403)
  assert.strictEqual((await call(adminA, 'POST', '/jobs', jobBody(appB))).statusCode, 403)
  assert.strictEqual((await call(adminA, 'POST', '/jobs', jobBody())).statusCode, 403)
  assert.strictEqual((await call(allAdmin, 'POST', '/jobs', jobBody())).statusCode, 403)
  assert.strictEqual((await call(adminA, 'POST', '/jobs', jobBody(appA))).statusCode, 200)
  assert.strictEqual((await call(superAdmin, 'POST', '/jobs', jobBody())).statusCode, 200)
  assert.strictEqual((await call(null, 'POST', '/jobs', jobBody())).statusCode, 200)

  // PUT /jobs/:id: the Watt comes from the existing job.
  const update = { ...jobBody(appA), name: 'job-a', schedule: '0 1 * * *' }
  const updateB = { ...jobBody(appB), name: 'job-b' }
  assert.strictEqual((await call(viewerA, 'PUT', `/jobs/${jobA.id}`, update)).statusCode, 403)
  assert.strictEqual((await call(adminA, 'PUT', `/jobs/${jobB.id}`, updateB)).statusCode, 403)
  assert.strictEqual((await call(adminA, 'PUT', `/jobs/${jobA.id}`, { ...update, applicationId: appB })).statusCode, 403)
  {
    const res = await call(adminA, 'PUT', `/jobs/${jobA.id}`, update)
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.json().schedule, '0 1 * * *')
  }

  // DELETE /jobs/:id: the Watt comes from the existing job.
  const removable = await createJob('removable', appA)
  assert.strictEqual((await call(viewerA, 'DELETE', `/jobs/${removable.id}`)).statusCode, 403)
  assert.strictEqual((await call(adminA, 'DELETE', `/jobs/${jobB.id}`)).statusCode, 403)
  assert.strictEqual((await call(adminA, 'DELETE', `/jobs/${removable.id}`)).statusCode, 200)
  assert.strictEqual((await call(null, 'GET', `/jobs/${removable.id}`)).statusCode, 404)
})

test('bulk and message REST writes are not exposed', async (t) => {
  const { call, jobA } = await setup(t)

  assert.strictEqual((await call(superAdmin, 'PUT', `/jobs?where.id.eq=${jobA.id}`, { paused: true })).statusCode, 404)
  assert.strictEqual((await call(superAdmin, 'POST', '/messages', { jobId: jobA.id })).statusCode, 404)
  assert.strictEqual((await call(superAdmin, 'PUT', '/messages', { failed: true })).statusCode, 404)
  assert.strictEqual((await call(superAdmin, 'PUT', '/messages/1', { failed: true })).statusCode, 404)
  assert.strictEqual((await call(superAdmin, 'DELETE', '/messages/1')).statusCode, 404)
})

test('ICC system jobs: every user reads, only super-admins write', async (t) => {
  const { call } = await setup(t)

  assert.strictEqual((await call(viewerA, 'GET', '/icc-jobs')).statusCode, 200)
  assert.strictEqual((await call(viewerA, 'GET', '/icc-jobs/sync')).statusCode, 200)

  for (const user of [allAdmin, adminA, viewerA]) {
    assert.strictEqual((await call(user, 'PUT', '/icc-jobs', { sync: '0 0 3 1 *' })).statusCode, 403)
    assert.strictEqual((await call(user, 'PUT', '/icc-jobs/sync', { schedule: '0 0 3 1 *' })).statusCode, 403)
  }
  assert.strictEqual((await call(superAdmin, 'PUT', '/icc-jobs/sync', { schedule: '0 0 3 1 *' })).statusCode, 200)
  {
    const res = await call(superAdmin, 'PUT', '/icc-jobs', { sync: '0 0 4 1 *' })
    assert.strictEqual(res.statusCode, 200)
    assert.strictEqual(res.json()[0].schedule, '0 0 4 1 *')
  }
  assert.strictEqual((await call(null, 'PUT', '/icc-jobs/sync', { schedule: '0 0 5 1 *' })).statusCode, 200)
})
