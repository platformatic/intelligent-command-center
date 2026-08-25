'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { getServer } = require('../helper')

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

test('executeApplicationCommand dispatches run-scheduled-job to a pod of the application', async (t) => {
  const server = await getServer(t)

  assert.ok(typeof server.executeApplicationCommand === 'function')
  assert.ok(server.applicationMachines instanceof Map)

  const messages = []
  const { connection } = mockConnection(messages)

  server.registerClientHandler(connection, 'pod-1', 'app-1')

  const job = { name: 'cleanup', callbackUrl: 'http://service.plt.local/cleanup', method: 'POST' }
  const result = await server.executeApplicationCommand('app-1', 'run-scheduled-job', job)

  assert.strictEqual(result.machineId, 'pod-1')
  assert.strictEqual(result.triggered, true)
  // The pod answers with the execution result, correlated by this id.
  assert.strictEqual(typeof result.requestId, 'string')
  assert.deepStrictEqual(messages, [{ requestId: result.requestId, command: 'run-scheduled-job', params: job }])
})

test('executeApplicationCommand rotates across the application pods', async (t) => {
  const server = await getServer(t)

  const messages1 = []
  const messages2 = []
  server.registerClientHandler(mockConnection(messages1).connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages2).connection, 'pod-2', 'app-1')

  const first = await server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' })
  const second = await server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' })

  assert.notStrictEqual(first.machineId, second.machineId)
  assert.strictEqual(messages1.length, 1)
  assert.strictEqual(messages2.length, 1)
})

test('executeApplicationCommand throws 503 when the application has no connected pods', async (t) => {
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 50 })

  await assert.rejects(
    server.executeApplicationCommand('missing-app', 'run-scheduled-job', {}),
    (err) => {
      assert.match(err.message, /No active connection for application missing-app/)
      assert.strictEqual(err.statusCode, 503)
      assert.strictEqual(err.code, 'PLT_MAIN_NO_ACTIVE_APPLICATION_CONNECTION')
      return true
    }
  )
})

test('executeApplicationCommand dispatches a non-cron command to one pod on another main instance', async (t) => {
  const origin = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 1000 })
  const remote1 = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 1000 })
  const remote2 = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 1000 })
  const messages1 = []
  const messages2 = []

  await remote1.registerClientHandler(mockConnection(messages1).connection, 'pod-1', 'app-1')
  await remote2.registerClientHandler(mockConnection(messages2).connection, 'pod-2', 'app-1')

  const result = await origin.executeApplicationCommand('app-1', 'trigger-heapprofile', { reason: 'manual' })

  assert.ok(['pod-1', 'pod-2'].includes(result.machineId))
  assert.strictEqual(messages1.length + messages2.length, 1)
  assert.deepStrictEqual(messages1[0] ?? messages2[0], {
    command: 'trigger-heapprofile',
    params: { reason: 'manual' }
  })
})

test('executeApplicationCommand skips pods whose connection dropped', async (t) => {
  const server = await getServer(t)

  const messages1 = []
  const messages2 = []
  const first = mockConnection(messages1)
  server.registerClientHandler(first.connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages2).connection, 'pod-2', 'app-1')

  first.handlers.close()

  const result = await server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' })
  assert.strictEqual(result.machineId, 'pod-2')
  assert.strictEqual(messages1.length, 0)
  assert.strictEqual(messages2.length, 1)
})

test('registerClientHandler cleans up the application mapping on close', async (t) => {
  const server = await getServer(t)

  const { connection, handlers } = mockConnection()
  server.registerClientHandler(connection, 'pod-1', 'app-1')

  assert.ok(server.applicationMachines.get('app-1').has('pod-1'))

  handlers.close()

  assert.strictEqual(server.applicationMachines.get('app-1'), undefined)
})

test('executeApplicationCommand reports a synchronous send failure without retrying another pod', async (t) => {
  const server = await getServer(t)
  const messages = []
  const failed = mockConnection([], {
    send: () => {
      throw new Error('socket closed')
    }
  })

  server.registerClientHandler(failed.connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages).connection, 'pod-2', 'app-1')

  await assert.rejects(
    server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' }),
    /socket closed/
  )

  assert.deepStrictEqual([...server.applicationMachines.get('app-1')], ['pod-2'])
  assert.strictEqual(messages.length, 0)
})

test('executeApplicationCommand reports an asynchronous send failure without retrying another pod', async (t) => {
  const server = await getServer(t)
  const messages = []
  const failed = mockConnection([], {
    send: (_message, callback) => {
      queueMicrotask(() => callback(new Error('socket closed')))
    }
  })

  server.registerClientHandler(failed.connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages).connection, 'pod-2', 'app-1')

  await assert.rejects(
    server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' }),
    /socket closed/
  )

  assert.deepStrictEqual([...server.applicationMachines.get('app-1')], ['pod-2'])
  assert.strictEqual(messages.length, 0)
})

test('executeApplicationCommand reports a send timeout without retrying another pod', async (t) => {
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 300 })
  const messages = []
  const stalled = mockConnection([], {
    send: (_message, _callback) => {}
  })

  server.registerClientHandler(stalled.connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages).connection, 'pod-2', 'app-1')

  await assert.rejects(
    server.executeApplicationCommand('app-1', 'trigger-flamegraph'),
    /Timed out sending command to machine pod-1/
  )

  assert.strictEqual(messages.length, 0)
})

test('executeApplicationCommand skips sockets which are not open', async (t) => {
  const server = await getServer(t)
  const messages = []

  server.registerClientHandler(mockConnection([], { readyState: 3 }).connection, 'pod-1', 'app-1')
  server.registerClientHandler(mockConnection(messages, { readyState: 1 }).connection, 'pod-2', 'app-1')

  const result = await server.executeApplicationCommand('app-1', 'run-scheduled-job', { name: 'job' })

  assert.strictEqual(result.machineId, 'pod-2')
  assert.strictEqual(messages.length, 1)
})

test('registerClientHandler replaces a machine application mapping', async (t) => {
  const server = await getServer(t)
  const previous = mockConnection()
  const messages = []
  const replacement = mockConnection(messages)

  server.registerClientHandler(previous.connection, 'pod-1', 'app-1')
  server.registerClientHandler(replacement.connection, 'pod-1', 'app-2')

  assert.strictEqual(server.isCurrentMachineConnection('pod-1', previous.connection), false)
  assert.strictEqual(server.isCurrentMachineConnection('pod-1', replacement.connection), true)
  assert.strictEqual(server.applicationMachines.get('app-1'), undefined)
  assert.ok(server.applicationMachines.get('app-2').has('pod-1'))

  previous.handlers.close()
  const result = await server.executeApplicationCommand('app-2', 'run-scheduled-job', { name: 'job' })
  assert.strictEqual(result.machineId, 'pod-1')
  assert.strictEqual(messages.length, 1)
})

test('executePodCommand sends the command directly when the pod is connected locally', async (t) => {
  const server = await getServer(t)
  const podId = `pod-${randomUUID()}`

  const messages = []
  const { connection } = mockConnection(messages)
  server.registerClientHandler(connection, podId, 'app-1')

  const result = await server.executePodCommand(podId, 'stop-profiling', { types: ['cpu'] })

  assert.deepStrictEqual(result, { triggered: true })
  assert.deepStrictEqual(messages, [{ command: 'stop-profiling', params: { types: ['cpu'] } }])
})

test('executePodCommand dispatches to a pod connected to another main instance', async (t) => {
  const origin = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 1000 })
  const remote = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 1000 })
  const podId = `pod-${randomUUID()}`

  const messages = []
  remote.registerClientHandler(mockConnection(messages).connection, podId, 'app-1')

  const result = await origin.executePodCommand(podId, 'start-profiling', { types: ['cpu', 'heap'] })

  assert.strictEqual(result.machineId, podId)
  assert.strictEqual(result.triggered, true)
  assert.deepStrictEqual(messages, [{
    command: 'start-profiling',
    params: { types: ['cpu', 'heap'] }
  }])
})

test('executePodCommand does not fall back to another pod of the same application', async (t) => {
  const origin = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })
  const remote = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })
  const connectedPodId = `pod-${randomUUID()}`
  const missingPodId = `pod-${randomUUID()}`

  const messages = []
  remote.registerClientHandler(mockConnection(messages).connection, connectedPodId, 'app-1')

  await assert.rejects(
    origin.executePodCommand(missingPodId, 'stop-profiling'),
    (err) => {
      assert.match(err.message, new RegExp(`No active connection for machine ${missingPodId}`))
      assert.strictEqual(err.statusCode, 503)
      assert.strictEqual(err.code, 'PLT_MAIN_NO_ACTIVE_MACHINE_CONNECTION')
      return true
    }
  )

  assert.strictEqual(messages.length, 0)
})

test('executePodCommand rejects unknown commands', async (t) => {
  const server = await getServer(t)
  const podId = `pod-${randomUUID()}`

  const { connection } = mockConnection()
  server.registerClientHandler(connection, podId, 'app-1')

  await assert.rejects(
    server.executePodCommand(podId, 'unknown-command'),
    /Unknown command: unknown-command/
  )
})
