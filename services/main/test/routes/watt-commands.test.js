'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { WebSocket } = require('ws')
const { once } = require('events')
const { randomUUID } = require('node:crypto')
const { getServer, startK8sAuthService, startControlPlane, startCron } = require('../helper')

test('execute trigger-flamegraph command on pod', async (t) => {
  const applicationId = 'test-app-123'
  const podId = 'test-pod-456'

  const controlPlaneUrl = await startControlPlane(t, {
    getMachineDetails: async ({ podId }) => {
      return { id: podId, applicationId }
    }
  })

  const k8sAuth = await startK8sAuthService(t)

  const server = await getServer(t, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl,
    PLT_DISABLE_MACHINE_AUTH: false
  })

  const url = server.url

  const jwt = k8sAuth.generateToken(podId)
  const wsUrl = url.replace('http', 'ws') + `/api/updates/applications/${applicationId}`

  const socket = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${jwt}`
    }
  })

  await once(socket, 'open')

  const responsePromise = server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'trigger-flamegraph'
    }
  })

  const [data] = await once(socket, 'message')
  const receivedCommand = JSON.parse(data)

  const response = await responsePromise

  assert.strictEqual(response.statusCode, 200)
  const result = JSON.parse(response.body)
  assert.strictEqual(result.success, true)
  assert.strictEqual(result.message, `Command 'trigger-flamegraph' executed for machine ${podId}`)
  assert.deepStrictEqual(result.data, { triggered: true })

  assert.deepStrictEqual(receivedCommand, { command: 'trigger-flamegraph', params: {} })

  socket.close()
})

test('execute command with params on pod', async (t) => {
  const applicationId = 'test-app-123'
  const podId = 'test-pod-456'

  const controlPlaneUrl = await startControlPlane(t, {
    getMachineDetails: async ({ podId }) => {
      return { id: podId, applicationId }
    }
  })

  const k8sAuth = await startK8sAuthService(t)

  const server = await getServer(t, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl,
    PLT_DISABLE_MACHINE_AUTH: false
  })

  const url = server.url

  const jwt = k8sAuth.generateToken(podId)
  const wsUrl = url.replace('http', 'ws') + `/api/updates/applications/${applicationId}`

  const socket = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${jwt}`
    }
  })

  await once(socket, 'open')

  const responsePromise = server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'trigger-flamegraph',
      params: { duration: 30 }
    }
  })

  const [data] = await once(socket, 'message')
  const receivedCommand = JSON.parse(data)

  const response = await responsePromise

  assert.strictEqual(response.statusCode, 200)
  const result = JSON.parse(response.body)
  assert.strictEqual(result.success, true)
  assert.strictEqual(result.message, `Command 'trigger-flamegraph' executed for machine ${podId}`)

  assert.deepStrictEqual(receivedCommand, { command: 'trigger-flamegraph', params: { duration: 30 } })

  socket.close()
})

test('execute command on non-connected pod returns error', async (t) => {
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })
  const podId = `pod-${randomUUID()}`

  const response = await server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'trigger-flamegraph'
    }
  })

  // No replica holds the pod connection: the distributed dispatch times out
  assert.strictEqual(response.statusCode, 503)
  const result = JSON.parse(response.body)
  assert.ok(result.message.includes(`No active connection for machine ${podId}`))
})

test('execute unknown command returns error', async (t) => {
  const applicationId = 'test-app-123'
  const podId = 'test-pod-456'

  const controlPlaneUrl = await startControlPlane(t, {
    getMachineDetails: async ({ podId }) => {
      return { id: podId, applicationId }
    }
  })

  const k8sAuth = await startK8sAuthService(t)

  const server = await getServer(t, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl,
    PLT_DISABLE_MACHINE_AUTH: false
  })

  const url = server.url

  const jwt = k8sAuth.generateToken(podId)
  const wsUrl = url.replace('http', 'ws') + `/api/updates/applications/${applicationId}`

  const socket = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${jwt}`
    }
  })

  await once(socket, 'open')

  const response = await server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'unknown-command'
    }
  })

  assert.strictEqual(response.statusCode, 400)

  socket.close()
})

test('scheduler/run correlates the cron run record with the dispatched command', async (t) => {
  const cron = await startCron(t)
  const server = await getServer(t, { PLT_CRON_URL: cron.url })

  // The command bus is a Valkey instance shared by every test process: a unique
  // application keeps this test from picking up another test's commands.
  const applicationId = randomUUID()
  const sent = []
  const handlers = {}
  server.registerClientHandler({
    send: (message) => sent.push(JSON.parse(message)),
    on: (event, handler) => { handlers[event] = handler }
  }, `pod-${applicationId}`, applicationId)

  const response = await server.inject({
    method: 'POST',
    url: `/api/applications/${applicationId}/scheduler/run`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret',
      'x-plt-cron-message-id': '123'
    },
    payload: { name: 'nightly', source: 'config' }
  })

  assert.strictEqual(response.statusCode, 200)
  const body = JSON.parse(response.body)
  assert.strictEqual(body.success, true)
  assert.strictEqual(body.machineId, `pod-${applicationId}`)
  assert.strictEqual(body.data.triggered, true)
  assert.strictEqual(typeof body.data.requestId, 'string')
  assert.strictEqual(sent[0].requestId, body.data.requestId)

  handlers.message(JSON.stringify({
    requestId: body.data.requestId,
    success: false,
    error: { name: 'Error', message: 'nightly blew up' }
  }))

  const [report] = await once(cron.events, 'result')
  assert.strictEqual(report.messageId, '123')
  assert.strictEqual(report.success, false)
})

test('execute trigger-heapprofile command on pod', async (t) => {
  const applicationId = 'test-app-123'
  const podId = 'test-pod-456'

  const controlPlaneUrl = await startControlPlane(t, {
    getMachineDetails: async ({ podId }) => {
      return { id: podId, applicationId }
    }
  })

  const k8sAuth = await startK8sAuthService(t)

  const server = await getServer(t, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl,
    PLT_DISABLE_MACHINE_AUTH: false
  })

  const url = server.url

  const jwt = k8sAuth.generateToken(podId)
  const wsUrl = url.replace('http', 'ws') + `/api/updates/applications/${applicationId}`

  const socket = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${jwt}`
    }
  })

  await once(socket, 'open')

  const responsePromise = server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'trigger-heapprofile'
    }
  })

  const [data] = await once(socket, 'message')
  const receivedCommand = JSON.parse(data)

  const response = await responsePromise

  assert.strictEqual(response.statusCode, 200)
  const result = JSON.parse(response.body)
  assert.strictEqual(result.success, true)
  assert.strictEqual(result.message, `Command 'trigger-heapprofile' executed for machine ${podId}`)
  assert.deepStrictEqual(result.data, { triggered: true })

  assert.deepStrictEqual(receivedCommand, { command: 'trigger-heapprofile', params: {} })

  socket.close()
})

test('execute trigger-heapprofile command with params on pod', async (t) => {
  const applicationId = 'test-app-123'
  const podId = 'test-pod-456'

  const controlPlaneUrl = await startControlPlane(t, {
    getMachineDetails: async ({ podId }) => {
      return { id: podId, applicationId }
    }
  })

  const k8sAuth = await startK8sAuthService(t)

  const server = await getServer(t, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl,
    PLT_DISABLE_MACHINE_AUTH: false
  })

  const url = server.url

  const jwt = k8sAuth.generateToken(podId)
  const wsUrl = url.replace('http', 'ws') + `/api/updates/applications/${applicationId}`

  const socket = new WebSocket(wsUrl, {
    headers: {
      Authorization: `Bearer ${jwt}`
    }
  })

  await once(socket, 'open')

  const responsePromise = server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'trigger-heapprofile',
      params: { sampleSize: 512 }
    }
  })

  const [data] = await once(socket, 'message')
  const receivedCommand = JSON.parse(data)

  const response = await responsePromise

  assert.strictEqual(response.statusCode, 200)
  const result = JSON.parse(response.body)
  assert.strictEqual(result.success, true)
  assert.strictEqual(result.message, `Command 'trigger-heapprofile' executed for machine ${podId}`)

  assert.deepStrictEqual(receivedCommand, { command: 'trigger-heapprofile', params: { sampleSize: 512 } })

  socket.close()
})

test('execute start-profiling and stop-profiling commands on pod', async (t) => {
  const server = await getServer(t)
  const podId = `pod-${randomUUID()}`

  const sent = []
  server.registerClientHandler({
    send: (message) => sent.push(JSON.parse(message)),
    on: () => {}
  }, podId, 'app-1')

  const stopResponse = await server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'stop-profiling',
      params: { types: ['cpu', 'heap'] }
    }
  })

  assert.strictEqual(stopResponse.statusCode, 200)
  const stopResult = JSON.parse(stopResponse.body)
  assert.strictEqual(stopResult.success, true)
  assert.deepStrictEqual(stopResult.data, { triggered: true })

  const startResponse = await server.inject({
    method: 'POST',
    url: `/api/pods/${podId}/command`,
    headers: {
      'x-plt-icc-session-secret': 'test-secret'
    },
    payload: {
      command: 'start-profiling',
      params: { types: ['cpu'] }
    }
  })

  assert.strictEqual(startResponse.statusCode, 200)

  assert.deepStrictEqual(sent, [
    { command: 'stop-profiling', params: { types: ['cpu', 'heap'] } },
    { command: 'start-profiling', params: { types: ['cpu'] } }
  ])
})
