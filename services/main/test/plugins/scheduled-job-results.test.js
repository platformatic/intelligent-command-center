'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const { randomUUID } = require('node:crypto')
const { getServer, startCron } = require('../helper')

function mockConnection (messages = [], options = {}) {
  const handlers = {}

  return {
    handlers,
    connection: {
      readyState: options.readyState,
      send: options.send ?? ((message) => {
        messages.push(JSON.parse(message))
      }),
      on: (event, handler) => {
        handlers[event] = handler
      }
    }
  }
}

// The command bus is a Valkey instance shared by every test process, so each
// test uses its own application to avoid picking up another test's commands.
async function dispatchJob (server, options = {}) {
  const applicationId = randomUUID()
  const messages = []
  const { connection, handlers } = mockConnection(messages)
  server.registerClientHandler(connection, `pod-${applicationId}`, applicationId)

  const result = await server.executeApplicationCommand(
    applicationId,
    'run-scheduled-job',
    { name: 'nightly' },
    { cronMessageId: options.cronMessageId ?? '42' }
  )

  return { applicationId, messages, handlers, result }
}

test('run-scheduled-job carries a requestId so the pod can report the execution result', async (t) => {
  const server = await getServer(t)

  const { applicationId, messages, result } = await dispatchJob(server)

  assert.strictEqual(messages.length, 1)
  assert.strictEqual(messages[0].command, 'run-scheduled-job')
  assert.deepStrictEqual(messages[0].params, { name: 'nightly' })
  assert.strictEqual(typeof messages[0].requestId, 'string')
  assert.ok(messages[0].requestId.length > 0)

  assert.strictEqual(result.machineId, `pod-${applicationId}`)
  assert.strictEqual(result.triggered, true)
  assert.strictEqual(result.requestId, messages[0].requestId)
})

test('commands which do not report a result carry no requestId', async (t) => {
  const server = await getServer(t)

  const applicationId = randomUUID()
  const messages = []
  server.registerClientHandler(mockConnection(messages).connection, `pod-${applicationId}`, applicationId)

  await server.executeApplicationCommand(applicationId, 'trigger-flamegraph', { duration: 10 })

  assert.deepStrictEqual(messages, [{ command: 'trigger-flamegraph', params: { duration: 10 } }])
})

test('a successful execution result is reported to the cron run record', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers, result } = await dispatchJob(server, { cronMessageId: '77' })

  handlers.message(JSON.stringify({
    requestId: result.requestId,
    success: true,
    result: { executed: true }
  }))

  const [report] = await once(cron.events, 'result')

  assert.strictEqual(report.messageId, '77')
  assert.strictEqual(report.success, true)
  assert.deepStrictEqual(report.result, { executed: true })
})

test('a failed execution result is reported to the cron run record', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers, result } = await dispatchJob(server)

  handlers.message(JSON.stringify({
    requestId: result.requestId,
    success: false,
    error: { name: 'Error', message: 'job blew up' }
  }))

  const [report] = await once(cron.events, 'result')

  assert.strictEqual(report.messageId, '42')
  assert.strictEqual(report.success, false)
  assert.deepStrictEqual(report.error, { name: 'Error', message: 'job blew up' })
})

test('an invalid execution result is ignored until the pod sends a valid result', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers, result } = await dispatchJob(server)

  handlers.message(JSON.stringify({ requestId: result.requestId, result: { executed: true } }))
  handlers.message(JSON.stringify({ requestId: result.requestId, success: true, result: { executed: true } }))

  const [report] = await once(cron.events, 'result')
  assert.strictEqual(report.success, true)
  assert.deepStrictEqual(report.result, { executed: true })
})

test('a duplicate reply for the same requestId is reported once', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers, result } = await dispatchJob(server)

  const reply = JSON.stringify({ requestId: result.requestId, success: true, result: {} })
  handlers.message(reply)
  handlers.message(reply)

  await once(cron.events, 'result')
  await new Promise((resolve) => setTimeout(resolve, 200))

  assert.strictEqual(cron.results.length, 1)
})

test('a reply for an unknown requestId is ignored', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers } = await dispatchJob(server)

  handlers.message(JSON.stringify({ requestId: 'not-a-pending-request', success: true }))
  handlers.message('not json at all')

  await new Promise((resolve) => setTimeout(resolve, 200))

  assert.strictEqual(cron.results.length, 0)
})

test('a pod which disconnects before replying fails the run', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const { handlers } = await dispatchJob(server)

  handlers.close()

  const [report] = await once(cron.events, 'result')

  assert.strictEqual(report.messageId, '42')
  assert.strictEqual(report.success, false)
  assert.match(report.error.message, /disconnected/)
})

test('a pod which never replies fails the run once the result timeout expires', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, {
    PLT_CRON_URL: cron.url,
    PLT_APPLICATION_COMMAND_RESULT_TIMEOUT: 300
  })

  await dispatchJob(server)

  const [report] = await once(cron.events, 'result')

  assert.strictEqual(report.messageId, '42')
  assert.strictEqual(report.success, false)
  assert.match(report.error.message, /did not report/)
})

test('a run dispatched without a cron run record is not reported', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  const applicationId = randomUUID()
  const messages = []
  const { connection, handlers } = mockConnection(messages)
  server.registerClientHandler(connection, `pod-${applicationId}`, applicationId)

  const result = await server.executeApplicationCommand(applicationId, 'run-scheduled-job', { name: 'nightly' })

  handlers.message(JSON.stringify({ requestId: result.requestId, success: false, error: { message: 'boom' } }))

  await new Promise((resolve) => setTimeout(resolve, 200))

  assert.strictEqual(cron.results.length, 0)
})
