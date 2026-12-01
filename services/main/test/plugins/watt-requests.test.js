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

// A connected pod whose frames are recorded, and which answers the last one with a result
function connectPod (server, podId, capabilities) {
  const sent = []
  const connection = { send: (message) => { sent.push(JSON.parse(message)) }, on: () => {} }
  server.registerClientHandler(connection, podId, undefined, capabilities ? { capabilities } : undefined)

  const send = async (command, params, result, success = true) => {
    const dispatch = server.executeMachineCommand(podId, command, params)
    await new Promise(resolve => setImmediate(resolve))
    server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent.at(-1).requestId, success, ...(success ? { result } : { error: result }) }))
    return dispatch
  }

  return { sent, send }
}

test('an awaited command resolves with the answer of the pod', async (t) => {
  const server = await getServer(t)
  const podId = 'durable-pod-1'
  const { sent, send } = connectPod(server, podId, ['application-command'])
  const types = { objects: 'lavoratore', other: 'lavoratore', front: 'next' }
  const answers = (applications, skipped = ['front']) => ({ applications, skipped, errors: {}, types })

  // The pod receives the command of watt-extra for its applications, with the message of Lavoratore, and answers
  // with what each application said: ICC makes one answer of them
  const applications = { objects: { promoted: true, status: 'applied', generation: 3, admission: 2 }, other: { promoted: false, status: 'unsupported' } }
  const promoted = await send('durable-objects-promote', { generation: 3 }, answers(applications))
  assert.deepStrictEqual(sent[0], { requestId: sent[0].requestId, command: 'application-command', params: { name: 'plt:lavoratore:promote', payload: { generation: 3 } } })
  assert.deepStrictEqual(promoted, { triggered: true, requestId: sent[0].requestId, success: true, result: { promoted: true, applications } })

  // A failed answer is returned too, not thrown
  const failing = await send('durable-objects-drain', undefined, { name: 'Error', message: 'Runtime not started' }, false)
  assert.deepStrictEqual(failing, { triggered: true, requestId: sent[1].requestId, success: false, error: { name: 'Error', message: 'Runtime not started' } })

  // A drain and a resume undo each other: watt-extra runs them in the order they arrive, in their queue
  assert.deepStrictEqual(sent[1].params, { name: 'plt:lavoratore:drain', payload: {}, queue: 'durable-objects' })
  assert.strictEqual((await send('durable-objects-drain', undefined, answers({ objects: { status: 'draining' }, other: { status: 'drained' } }))).result.status, 'draining')
  assert.deepStrictEqual((await send('durable-objects-resume', undefined, answers({ objects: { resumed: true } }))).result, { resumed: true, applications: { objects: { resumed: true } } })
  assert.deepStrictEqual(sent.at(-1).params, { name: 'plt:lavoratore:resume', payload: {}, queue: 'durable-objects' })

  // A reply from another pod is ignored, and the dispatch waits for the right one
  server.registerClientHandler({ send: () => {}, on: () => {} }, 'durable-pod-2')
  const waiting = server.executeMachineCommand(podId, 'durable-objects-drain')
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(server.handleMachineCommandReply('durable-pod-2', JSON.stringify({ requestId: sent.at(-1).requestId, success: true, result: {} })), false)
  server.handleMachineCommandReply(podId, JSON.stringify({ requestId: sent.at(-1).requestId, success: true, result: answers({ objects: { status: 'drained' } }) }))
  assert.strictEqual((await waiting).result.status, 'drained')

  // A Lavoratore application which has no handler is not one which is not Lavoratore: the pod is not resumed while
  // one of its Lavoratore applications could not resume, whatever the others say, and the frontend does not count
  const partial = await send('durable-objects-resume', undefined, answers({ objects: { resumed: true } }, ['other', 'front']))
  assert.deepStrictEqual(partial.result, { resumed: false, applications: { objects: { resumed: true } }, skipped: ['other'] })

  // Nor is it promoted, or drained, while one did not answer: that application promoted nothing, and can still own
  // objects, so the operation stays pending, whatever the others say, and when none answered at all
  const older = await send('durable-objects-promote', { generation: 3 }, answers({ objects: { promoted: true, status: 'applied' } }, ['other', 'front']))
  assert.deepStrictEqual(older.result, { promoted: false, applications: { objects: { promoted: true, status: 'applied' } }, skipped: ['other'] })
  assert.deepStrictEqual((await send('durable-objects-promote', { generation: 3 }, answers({}, ['objects', 'other', 'front']))).result, { promoted: false, applications: {}, skipped: ['objects', 'other'] })
  assert.deepStrictEqual((await send('durable-objects-drain', undefined, answers({ objects: { status: 'drained' } }, ['other', 'front']))).result, { status: 'partial', applications: { objects: { status: 'drained' } }, skipped: ['other'] })
  assert.deepStrictEqual((await send('durable-objects-drain', undefined, answers({}, ['objects', 'other', 'front']))).result, { status: 'partial', applications: {}, skipped: ['objects', 'other'] })
  // The progress of the ones which answered is still told
  assert.strictEqual((await send('durable-objects-drain', undefined, answers({ objects: { status: 'draining' } }, ['other']))).result.status, 'draining')

  // An explicit answer that there is nothing to do is an answer
  assert.deepStrictEqual((await send('durable-objects-drain', undefined, answers({ objects: { status: 'drained' }, other: { status: 'unsupported' } }))).result.status, 'drained')
  assert.strictEqual((await send('durable-objects-promote', { generation: 3 }, answers({ objects: { promoted: true }, other: { status: 'unsupported' } }))).result.promoted, true)

  // An application whose type the pod could not tell may be a Lavoratore: nothing is confirmed for it
  const unknown = { applications: { objects: { resumed: true } }, skipped: ['other', 'front'], errors: {}, types: { objects: 'lavoratore', other: null, front: 'next' } }
  assert.deepStrictEqual((await send('durable-objects-resume', undefined, unknown)).result, { resumed: false, applications: { objects: { resumed: true } }, skipped: ['other'] })
  assert.strictEqual((await send('durable-objects-promote', { generation: 3 }, { ...unknown, applications: { objects: { promoted: true } } })).result.promoted, false)
  assert.strictEqual((await send('durable-objects-drain', undefined, { ...unknown, applications: { objects: { status: 'drained' } } })).result.status, 'partial')
  // And so does every skipped application of a pod which tells no type at all
  assert.deepStrictEqual((await send('durable-objects-resume', undefined, { applications: { objects: { resumed: true } }, skipped: ['front'], errors: {} })).result, { resumed: false, applications: { objects: { resumed: true } }, skipped: ['front'] })

  // An application which failed fails the command, and so does a pod with no Lavoratore application at all
  const broken = await send('durable-objects-drain', undefined, { applications: { other: { status: 'drained' } }, skipped: [], errors: { objects: 'Valkey is unreachable' }, types })
  assert.deepStrictEqual([broken.success, broken.error.message], [false, 'The durable-objects-drain command failed in the applications objects: Valkey is unreachable'])

  for (const command of ['durable-objects-promote', 'durable-objects-drain', 'durable-objects-resume']) {
    const unanswered = await send(command, command === 'durable-objects-promote' ? { generation: 1 } : undefined, { applications: {}, skipped: ['front', 'api'], errors: {}, types: { front: 'next', api: 'node' } })
    assert.deepStrictEqual([unanswered.success, unanswered.error.message], [false, `No Lavoratore application of the pod handles the ${command} command`])
  }

  // The list of the objects of the pod: a pod which lists nothing holds no object
  const counter = { className: 'Counter', id: 'a1', name: 'a', state: 'active' }
  const listed = await send('durable-objects-list', { limit: 1 }, answers({ objects: { status: 'ok', total: 5, truncated: true, objects: [counter] }, other: { status: 'unsupported' } }))
  assert.deepStrictEqual(sent.at(-1).params, { name: 'plt:lavoratore:objects', payload: { limit: 1 }, silent: true })
  assert.deepStrictEqual(listed.result, { total: 5, truncated: true, applications: ['objects'], objects: [{ application: 'objects', ...counter }] })
  assert.deepStrictEqual((await send('durable-objects-list', undefined, answers({}, ['front']))).result, { total: 0, truncated: false, applications: [], objects: [] })

  // The commands which read can ask one application: it is named in the frame, not in the message
  const page = { status: 'ok', className: 'Counter', total: 12, objects: [] }
  const index = await send('durable-objects-index', { application: 'objects', className: 'Counter', prefix: 'cart-' }, { applications: { objects: page }, skipped: [], errors: {}, types: { objects: 'lavoratore' } })
  assert.deepStrictEqual(sent.at(-1).params, { name: 'plt:lavoratore:objects:index', application: 'objects', payload: { className: 'Counter', prefix: 'cart-' }, silent: true })
  assert.deepStrictEqual(index.result, { applications: { objects: page } })

  const listedOne = await send('durable-objects-list', { application: 'objects', offset: 20 }, { applications: { objects: { total: 1, objects: [counter] } }, skipped: [], errors: {}, types: { objects: 'lavoratore' } })
  assert.deepStrictEqual(sent.at(-1).params, { name: 'plt:lavoratore:objects', application: 'objects', payload: { offset: 20 }, silent: true })
  assert.strictEqual(listedOne.result.total, 1)

  for (const [command, name] of [['durable-objects-members', 'plt:lavoratore:members'], ['durable-objects-classes', 'plt:lavoratore:classes'], ['durable-objects-diagnose', 'plt:lavoratore:diagnose']]) {
    const answered = await send(command, undefined, answers({ objects: { status: 'ok' } }, ['other', 'front']))
    assert.deepStrictEqual(sent.at(-1).params, { name, payload: {}, silent: true })
    assert.deepStrictEqual(answered.result, { applications: { objects: { status: 'ok' } }, skipped: ['other'] })
  }

  // An answer which is not the one of the command fails
  assert.strictEqual((await send('durable-objects-promote', { generation: 1 }, { promoted: true })).success, false)

  // The other commands are sent as they are
  await server.executeMachineCommand(podId, 'start-profiling', { type: 'cpu' })
  assert.deepStrictEqual(sent.at(-1), { command: 'start-profiling', params: { type: 'cpu' } })
})

test('a pod whose watt-extra predates the application command receives the commands of its time', async (t) => {
  const server = await getServer(t)
  const podId = 'durable-pod-old'
  const { sent, send } = connectPod(server, podId)

  // The command as it is, and the answer the pod made itself
  const result = { promoted: true, applications: { objects: { promoted: true, status: 'applied', generation: 3, admission: 2 } } }
  assert.deepStrictEqual((await send('durable-objects-promote', { generation: 3 }, result)).result, result)
  assert.deepStrictEqual(sent[0], { requestId: sent[0].requestId, command: 'durable-objects-promote', params: { generation: 3 } })

  for (const [command, answer] of [['durable-objects-drain', { status: 'draining', applications: {} }], ['durable-objects-resume', { resumed: true, applications: {} }], ['durable-objects-list', { total: 0, truncated: false, applications: [], objects: [] }]]) {
    assert.deepStrictEqual((await send(command, undefined, answer)).result, answer)
    assert.deepStrictEqual(sent.at(-1), { requestId: sent.at(-1).requestId, command, params: {} })
  }

  // An application it skipped did nothing of what was asked: the pod is not promoted, nor drained, on its word
  assert.deepStrictEqual((await send('durable-objects-promote', { generation: 3 }, { promoted: true, applications: {}, skipped: ['objects'] })).result, { promoted: false, applications: {}, skipped: ['objects'] })
  assert.deepStrictEqual((await send('durable-objects-drain', undefined, { status: 'drained', applications: { rooms: { status: 'drained' } }, skipped: ['objects'] })).result.status, 'partial')
  assert.deepStrictEqual((await send('durable-objects-drain', undefined, { status: 'draining', applications: {}, skipped: ['objects'] })).result.status, 'draining')
  assert.deepStrictEqual((await send('durable-objects-resume', undefined, { resumed: false, applications: {}, skipped: ['objects'] })).result.resumed, false)

  // It has none of the commands added since
  for (const command of ['durable-objects-index', 'durable-objects-members', 'durable-objects-classes', 'durable-objects-diagnose']) {
    await assert.rejects(server.executeMachineCommand(podId, command), new RegExp(`does not support the ${command} command`))
  }

  // A pod which connects again with a newer watt-extra is spoken to as such
  const upgraded = connectPod(server, podId, ['application-command', 'something-else'])
  await upgraded.send('durable-objects-resume', undefined, { applications: { objects: { resumed: true } }, skipped: [], errors: {}, types: { objects: 'lavoratore' } })
  assert.strictEqual(upgraded.sent[0].command, 'application-command')
})

test('an awaited command fails when the pod does not answer within the command timeout', async (t) => {
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })

  const mockConnection = { send: () => {}, on: () => {} }
  server.registerClientHandler(mockConnection, 'durable-pod-3')

  const result = await server.executeMachineCommand('durable-pod-3', 'durable-objects-drain')
  assert.strictEqual(result.success, false)
  assert.match(result.error.message, /did not report the result of the command within 200ms/)
})
