'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once, EventEmitter } = require('node:events')
const Fastify = require('fastify')
const { buildServer } = require('../helper')

async function startTarget (t) {
  const ee = new EventEmitter()
  const calls = []
  const target = Fastify()
  target.post('/', async (req) => {
    calls.push({ headers: req.headers, body: req.body })
    ee.emit('called')
    return { ok: true }
  })
  t.after(() => target.close())
  await target.listen({ port: 0 })
  return { url: `http://localhost:${target.server.address().port}`, calls, ee }
}

async function createJob (server, input) {
  return server.platformatic.entities.job.save({
    input: {
      name: 'nightly',
      method: 'POST',
      maxRetries: 3,
      ...input
    }
  })
}

// A message the executor already dispatched: the callback answered, so the run
// record exists, but the actual execution result is still unknown.
async function createDispatchedMessage (server, jobId, input = {}) {
  return server.platformatic.entities.message.save({
    input: {
      jobId,
      when: new Date(),
      sentAt: new Date(),
      method: 'POST',
      body: '{}',
      responseStatusCode: '200',
      ...input
    }
  })
}

async function findMessages (server, jobId) {
  return server.platformatic.entities.message.find({ where: { jobId: { eq: jobId } } })
}

test('the callback carries the cron message id so the result can be reported out of band', async (t) => {
  const server = await buildServer(t)
  const target = await startTarget(t)

  const job = await createJob(server, { callbackUrl: target.url })
  const message = await server.platformatic.entities.message.save({
    input: {
      jobId: job.id,
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' }
    }
  })

  await once(target.ee, 'called')

  assert.strictEqual(target.calls[0].headers['x-plt-cron-message-id'], String(message.id))
})

test('POST /messages/:id/result records a successful execution', async (t) => {
  const server = await buildServer(t)
  const target = await startTarget(t)

  const job = await createJob(server, { callbackUrl: target.url })
  const message = await createDispatchedMessage(server, job.id)

  const res = await server.inject({
    method: 'POST',
    url: `/messages/${message.id}/result`,
    payload: { success: true, result: { executed: true } }
  })

  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(res.json(), {
    messageId: Number(message.id),
    recorded: true,
    retryScheduled: false
  })

  const [stored] = await server.platformatic.entities.message.find({ where: { id: { eq: message.id } } })
  assert.strictEqual(stored.resultSuccess, true)
  assert.ok(stored.resultReportedAt, 'the result reception is recorded')
  assert.deepStrictEqual(JSON.parse(stored.resultBody), { executed: true })

  const [updatedJob] = await server.platformatic.entities.job.find({ where: { id: { eq: job.id } } })
  assert.strictEqual(updatedJob.status, 'success')

  const messages = await findMessages(server, job.id)
  assert.strictEqual(messages.length, 1, 'no retry is scheduled')
})

test('POST /messages/:id/result records a failed execution and schedules a retry', async (t) => {
  const server = await buildServer(t)
  const target = await startTarget(t)

  const job = await createJob(server, { callbackUrl: target.url, maxRetries: 10 })
  // A high retry count keeps the scheduled retry far enough in the future that
  // the executor does not pick it up while the test asserts on it.
  const message = await createDispatchedMessage(server, job.id, { retries: 5 })

  const res = await server.inject({
    method: 'POST',
    url: `/messages/${message.id}/result`,
    payload: { success: false, error: { name: 'Error', message: 'job blew up' } }
  })

  assert.strictEqual(res.statusCode, 200)
  assert.deepStrictEqual(res.json(), {
    messageId: Number(message.id),
    recorded: true,
    retryScheduled: true
  })

  const [stored] = await server.platformatic.entities.message.find({ where: { id: { eq: message.id } } })
  assert.strictEqual(stored.resultSuccess, false)
  assert.deepStrictEqual(JSON.parse(stored.resultBody), { name: 'Error', message: 'job blew up' })

  const [updatedJob] = await server.platformatic.entities.job.find({ where: { id: { eq: job.id } } })
  assert.strictEqual(updatedJob.status, 'failed')

  const messages = await findMessages(server, job.id)
  const retry = messages.find((m) => m.id !== message.id)
  assert.ok(retry, 'a retry message is scheduled')
  assert.strictEqual(retry.sentAt, null)
  assert.strictEqual(retry.retries, 6)
  assert.strictEqual(retry.noReschedule, true)
})

test('POST /messages/:id/result stops retrying once maxRetries is reached', async (t) => {
  const server = await buildServer(t)
  const target = await startTarget(t)

  const job = await createJob(server, { callbackUrl: target.url, maxRetries: 3 })
  const message = await createDispatchedMessage(server, job.id, { retries: 5 })

  const res = await server.inject({
    method: 'POST',
    url: `/messages/${message.id}/result`,
    payload: { success: false, error: { name: 'Error', message: 'job blew up' } }
  })

  assert.deepStrictEqual(res.json(), {
    messageId: Number(message.id),
    recorded: true,
    retryScheduled: false
  })

  const [updatedJob] = await server.platformatic.entities.job.find({ where: { id: { eq: job.id } } })
  assert.strictEqual(updatedJob.status, 'failed')

  const messages = await findMessages(server, job.id)
  assert.strictEqual(messages.length, 1, 'no retry is scheduled')
})

test('POST /messages/:id/result ignores a duplicate result for the same run', async (t) => {
  const server = await buildServer(t)
  const target = await startTarget(t)

  const job = await createJob(server, { callbackUrl: target.url, maxRetries: 10 })
  const message = await createDispatchedMessage(server, job.id, { retries: 5 })

  const payload = { success: false, error: { name: 'Error', message: 'job blew up' } }

  const first = await server.inject({ method: 'POST', url: `/messages/${message.id}/result`, payload })
  assert.strictEqual(first.json().recorded, true)

  // Command delivery is at least once: a duplicate execution must not produce a
  // second run record or a second retry.
  const second = await server.inject({ method: 'POST', url: `/messages/${message.id}/result`, payload })
  assert.strictEqual(second.statusCode, 200)
  assert.deepStrictEqual(second.json(), {
    messageId: Number(message.id),
    recorded: false,
    retryScheduled: false
  })

  const messages = await findMessages(server, job.id)
  assert.strictEqual(messages.length, 2, 'only one retry is scheduled')
})

test('POST /messages/:id/result returns 404 for an unknown run', async (t) => {
  const server = await buildServer(t)

  const res = await server.inject({
    method: 'POST',
    url: '/messages/424242/result',
    payload: { success: true }
  })

  assert.strictEqual(res.statusCode, 404)
  assert.strictEqual(res.json().code, 'PLT_CRON_MESSAGE_NOT_FOUND')
})
