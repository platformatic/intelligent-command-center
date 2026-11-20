'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { getServer } = require('../helper')

test('watt-requests plugin basic functionality', async (t) => {
  const server = await getServer(t)

  assert.ok(typeof server.executeMachineCommand === 'function')
  assert.ok(typeof server.registerClientHandler === 'function')
  assert.ok(server.machineConnections instanceof Map)
})

test('executeMachineCommand throws error for non-existent pod', async (t) => {
  const server = await getServer(t)

  await assert.rejects(
    server.executeMachineCommand('non-existent-pod', 'trigger-flamegraph'),
    /No active connection for machine non-existent-pod/
  )
})

test('executeMachineCommand throws error for unknown command', async (t) => {
  const server = await getServer(t)

  const mockConnection = {
    send: () => {},
    on: () => {}
  }

  const podId = 'test-pod-123'
  server.registerClientHandler(mockConnection, podId)

  await assert.rejects(
    server.executeMachineCommand(podId, 'unknown-command'),
    /Unknown command: unknown-command/
  )
})

test('executeMachineCommand sends trigger-flamegraph command to connected pod', async (t) => {
  const server = await getServer(t)

  let sentMessage = null
  const mockConnection = {
    send: (message) => {
      sentMessage = JSON.parse(message)
    },
    on: () => {}
  }

  const podId = 'test-pod-123'

  server.registerClientHandler(mockConnection, podId)

  const result = await server.executeMachineCommand(podId, 'trigger-flamegraph')

  assert.deepStrictEqual(sentMessage, { command: 'trigger-flamegraph', params: {} })
  assert.deepStrictEqual(result, { triggered: true })
})

test('executeMachineCommand sends command with params to connected pod', async (t) => {
  const server = await getServer(t)

  let sentMessage = null
  const mockConnection = {
    send: (message) => {
      sentMessage = JSON.parse(message)
    },
    on: () => {}
  }

  const podId = 'test-pod-123'

  server.registerClientHandler(mockConnection, podId)

  const params = { duration: 30, type: 'cpu' }
  const result = await server.executeMachineCommand(podId, 'trigger-flamegraph', params)

  assert.deepStrictEqual(sentMessage, { command: 'trigger-flamegraph', params })
  assert.deepStrictEqual(result, { triggered: true })
})

test('registerClientHandler manages connection lifecycle', async (t) => {
  const server = await getServer(t)

  const mockConnection = {
    on: () => {},
    send: () => {}
  }

  const podId = 'test-pod-123'

  server.registerClientHandler(mockConnection, podId)

  assert.strictEqual(server.machineConnections.get(podId), mockConnection)
})

test('registerClientHandler cleans up on connection close', async (t) => {
  const server = await getServer(t)

  const handlers = {}
  const mockConnection = {
    on: (event, handler) => {
      handlers[event] = handler
    },
    send: () => {}
  }

  const podId = 'test-pod-cleanup'

  server.registerClientHandler(mockConnection, podId)

  assert.strictEqual(server.machineConnections.get(podId), mockConnection)

  handlers.close()

  assert.strictEqual(server.machineConnections.get(podId), undefined)
})

test('an awaited command resolves with the answer of the pod', async (t) => {
  const server = await getServer(t)

  const sent = []
  const mockConnection = {
    send: (message) => { sent.push(JSON.parse(message)) },
    on: () => {}
  }
  const podId = 'durable-pod-1'
  server.registerClientHandler(mockConnection, podId)

  // The pod answers while the dispatch waits
  const dispatch = server.executeMachineCommand(podId, 'durable-objects-promote', { generation: 3 })
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(sent.length, 1)
  assert.deepStrictEqual(sent[0], { requestId: sent[0].requestId, command: 'durable-objects-promote', params: { generation: 3 } })
  const result = { promoted: true, applications: { objects: { promoted: true, status: 'applied', generation: 3, admission: 2 } } }
  assert.strictEqual(server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent[0].requestId, success: true, result })), true)
  assert.deepStrictEqual(await dispatch, { triggered: true, requestId: sent[0].requestId, success: true, result })

  // A failed answer is returned too, not thrown
  const failing = server.executeMachineCommand(podId, 'durable-objects-drain')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepStrictEqual(sent[1].params, {})
  server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent[1].requestId, success: false, error: { name: 'Error', message: 'no Durable Objects application' } }))
  assert.deepStrictEqual(await failing, { triggered: true, requestId: sent[1].requestId, success: false, error: { name: 'Error', message: 'no Durable Objects application' } })

  // A reply from another pod is ignored, and the dispatch waits for the right one
  const other = { send: () => {}, on: () => {} }
  server.registerClientHandler(other, 'durable-pod-2')
  const waiting = server.executeMachineCommand(podId, 'durable-objects-drain')
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(server.handleMachineCommandReply('durable-pod-2', JSON.stringify({ requestId: sent[2].requestId, success: true, result: {} })), false)
  server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent[2].requestId, success: true, result: { status: 'draining', applications: {} } }))
  assert.strictEqual((await waiting).result.status, 'draining')
  // The list of the objects of the pod is awaited like the others
  const listing = server.executeMachineCommand(podId, 'durable-objects-list')
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(sent[3].command, 'durable-objects-list')
  const list = { total: 1, truncated: false, objects: [{ application: 'objects', className: 'Counter', id: 'a1', name: 'a', state: 'active' }] }
  server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent[3].requestId, success: true, result: list }))
  assert.deepStrictEqual((await listing).result, list)

  // The resume of a drained pod is awaited as well
  const resuming = server.executeMachineCommand(podId, 'durable-objects-resume')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepStrictEqual(sent[4], { requestId: sent[4].requestId, command: 'durable-objects-resume', params: {} })
  server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent[4].requestId, success: true, result: { resumed: true, applications: {} } }))
  assert.deepStrictEqual((await resuming).result, { resumed: true, applications: {} })
})

test('an awaited command fails when the pod does not answer within the command timeout', async (t) => {
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })

  const mockConnection = { send: () => {}, on: () => {} }
  server.registerClientHandler(mockConnection, 'durable-pod-3')

  const result = await server.executeMachineCommand('durable-pod-3', 'durable-objects-drain')
  assert.strictEqual(result.success, false)
  assert.match(result.error.message, /did not report the result of the command within 200ms/)
})
