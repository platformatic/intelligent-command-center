'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { MockAgent, setGlobalDispatcher, getGlobalDispatcher } = require('undici')
const { getServer, startControlPlane } = require('../helper')

const APP_ID = '6f0c2b4e-8f56-4a2b-9a57-1a2f6c1f4b10'
const OTHER_APP = '0b8f5d3c-2e4a-4c7b-8f1d-9a6e5c4b3a21'

function mockAuthorize (t) {
  const agent = new MockAgent()
  const previous = getGlobalDispatcher()
  setGlobalDispatcher(agent)
  t.after(() => setGlobalDispatcher(previous))
  agent
    .get('http://user-manager.plt.local')
    .intercept({ method: 'POST', path: '/authorize' })
    .reply((opts) => {
      const role = opts.headers.cookie.split('=')[1]
      const apps = role === 'none' ? {} : { [APP_ID]: role }
      return {
        statusCode: 200,
        data: { authorized: true, user: { id: role, role: 'user', grants: { all: null, apps } } }
      }
    })
    .persist()
}

test('pod commands need app:write on the pod application', async (t) => {
  const podId = `pod-${randomUUID()}`
  await startControlPlane(t, {
    getMachineDetails: async ({ machineId }) => ({ machineId, applicationId: machineId === podId ? APP_ID : OTHER_APP })
  })
  mockAuthorize(t)
  const server = await getServer(t, {
    PLT_APPLICATION_COMMAND_TIMEOUT: 200,
    PLT_CONTROL_PLANE_URL: process.env.PLT_CONTROL_PLANE_URL
  })

  async function send (role) {
    return server.inject({
      method: 'POST',
      url: `/api/pods/${podId}/command`,
      headers: { cookie: `auth-cookie-name=${role}` },
      payload: { command: 'trigger-flamegraph' }
    })
  }

  assert.strictEqual((await send('viewer')).statusCode, 403)
  assert.strictEqual((await send('none')).statusCode, 403)
  // An admin passes the check; the pod is not connected, so dispatch times out.
  assert.strictEqual((await send('admin')).statusCode, 503)
})

test('scheduler run needs app:write for a user', async (t) => {
  mockAuthorize(t)
  const server = await getServer(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 200 })
  const res = await server.inject({
    method: 'POST',
    url: `/api/applications/${APP_ID}/scheduler/run`,
    headers: { cookie: 'auth-cookie-name=viewer' },
    payload: { name: 'job' }
  })
  assert.strictEqual(res.statusCode, 403)
})
