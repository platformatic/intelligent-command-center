'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const Fastify = require('fastify')
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = require('undici')
const notificationsPlugin = require('../lib/notifications-plugin')
const { decide } = require('../services/user-manager/lib/authorize-decision')

async function buildApp (t, opts = {}) {
  const secret = process.env.PLT_ICC_SESSION_SECRET
  const url = process.env.PLT_NOTIFICATIONS_URL
  process.env.PLT_ICC_SESSION_SECRET = 'test-secret'
  process.env.PLT_NOTIFICATIONS_URL = 'http://notifications.plt.local'
  const previousDispatcher = getGlobalDispatcher()
  const dispatcher = new MockAgent()
  dispatcher.disableNetConnect()
  setGlobalDispatcher(dispatcher)
  const app = Fastify()
  t.after(async () => {
    await app.close()
    setGlobalDispatcher(previousDispatcher)
    await dispatcher.close()
    if (secret === undefined) {
      delete process.env.PLT_ICC_SESSION_SECRET
    } else {
      process.env.PLT_ICC_SESSION_SECRET = secret
    }

    if (url === undefined) {
      delete process.env.PLT_NOTIFICATIONS_URL
    } else {
      process.env.PLT_NOTIFICATIONS_URL = url
    }
  })
  await app.register(notificationsPlugin, { sourceService: 'scaler', ...opts })
  return { app, dispatcher, service: dispatcher.get('http://notifications.plt.local') }
}

test('the shared plugin sends the registered source and internal credentials', async t => {
  const { app, service, dispatcher } = await buildApp(t)
  let notification
  service.intercept({ path: '/internal/notifications', method: 'POST', headers: { 'x-plt-icc-session-secret': 'test-secret' } })
    .reply(200, request => {
      notification = JSON.parse(request.body)
      return { status: 'filtered', deliveries: [] }
    })
  const delivery = await app.sendNotification({ sourceService: 'forged', level: 'info', title: 'Title', message: 'Message' })
  assert.equal(notification.sourceService, 'scaler')
  assert.equal(notification.level, 'info')
  assert.deepEqual(delivery, { status: 'filtered', deliveries: [] })
  dispatcher.assertNoPendingInterceptors()
})

test('the shared plugin reports partial failures without retrying', async t => {
  const { app, service, dispatcher } = await buildApp(t)
  const deliveries = [{ provider: 'email', status: 'sent' }, { provider: 'slack', status: 'failed' }]
  service.intercept({ path: '/internal/notifications', method: 'POST' }).reply(502, { status: 'failed', deliveries })
  await assert.rejects(app.sendNotification({ level: 'warn', title: 'Title', message: 'Message' }), error => {
    assert.equal(error.statusCode, 502)
    assert.equal(error.code, 'PLT_ICC_NOTIFICATION_REQUEST_FAILED')
    assert.deepEqual(error.deliveries, deliveries)
    return true
  })
  dispatcher.assertNoPendingInterceptors()
})

test('the shared plugin bounds unavailable service requests', async t => {
  const { app, service } = await buildApp(t, { timeout: 10 })
  service.intercept({ path: '/internal/notifications', method: 'POST' }).reply(200, {}).delay(100)
  await assert.rejects(app.sendNotification({ level: 'warn', title: 'Title', message: 'Message' }))
})

test('service shutdown waits for outstanding notification requests', async t => {
  const { app, service } = await buildApp(t)
  service.intercept({ path: '/internal/notifications', method: 'POST' }).reply(200, { status: 'disabled', deliveries: [] }).delay(30)
  let isDelivered = false
  const delivery = app.sendNotification({ level: 'info', title: 'Title', message: 'Message' }).then(() => { isDelivered = true })
  await app.close()
  assert.equal(isDelivered, true)
  await delivery
  await assert.rejects(app.sendNotification({}), /shutting down/)
})

test('gateway authorization rejects browser publishing and restricts settings changes', () => {
  for (const role of ['super-admin', 'user']) {
    const principal = { user: { role }, grants: { all: 'admin', apps: {} } }
    assert.equal(decide({ ...principal, method: 'POST', path: '/notifications/internal/notifications' }).authorized, false)
    assert.equal(decide({ ...principal, method: 'PATCH', path: '/notifications/settings' }).authorized, role === 'super-admin')
  }
})
