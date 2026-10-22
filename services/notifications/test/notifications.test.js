'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const Fastify = require('fastify')
const fp = require('fastify-plugin')
const envPlugin = require('../plugins/env')
const providersPlugin = require('../plugins/providers')
const notificationsPlugin = require('../plugins/notifications')

test('disabled notifications preserve provider settings without reading settings or sending', async t => {
  const originalEnv = { ...process.env }
  process.env.PLT_ICC_SESSION_SECRET = 'test-secret'
  process.env.PLT_NOTIFICATIONS_ENABLED = 'false'
  t.after(() => {
    for (const name of ['PLT_ICC_SESSION_SECRET', 'PLT_NOTIFICATIONS_ENABLED']) {
      if (originalEnv[name] === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = originalEnv[name]
      }
    }
  })

  const app = Fastify()
  t.after(() => app.close())

  await app.register(envPlugin)
  await app.register(providersPlugin)
  await app.register(fp(async function (app) {
    app.decorate('getNotificationSettings', function () {
      assert.fail('Disabled delivery must not read settings')
    })
  }, { name: 'notification-settings' }))
  await app.register(notificationsPlugin)

  const deliverNotification = t.mock.method(app, 'deliverNotification', function () {
    assert.fail('Disabled delivery must not contact a provider')
  })
  const settings = {
    providers: ['email', 'slack'],
    emailRecipients: [],
    slackChannel: ''
  }

  assert.equal(app.env.PLT_NOTIFICATIONS_ENABLED, false)
  assert.doesNotThrow(() => app.validateNotificationProviders(settings))

  const result = await app.sendNotification({
    sourceService: 'scaler',
    level: 'critical',
    title: 'Capacity',
    message: 'Almost full'
  })

  assert.deepEqual(result, { status: 'disabled', deliveries: [] })
  assert.equal(deliverNotification.mock.callCount(), 0)
  assert.deepEqual(settings.providers, ['email', 'slack'])
})
