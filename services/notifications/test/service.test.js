'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const platformaticDb = require('@platformatic/db')

const databaseUrl = process.env.PLT_NOTIFICATIONS_TEST_DATABASE_URL
const root = join(__dirname, '..')
const adminHeaders = { 'x-user': JSON.stringify({ id: 'admin', role: 'super-admin' }) }
const internalHeaders = { 'x-plt-icc-session-secret': 'notification-test-secret' }
const notification = { sourceService: 'scaler', level: 'warn', title: 'Capacity', message: 'Almost full' }

test('notification service with PostgreSQL', { skip: !databaseUrl }, async t => {
  const originalEnv = { ...process.env }
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('PLT_NOTIFICATIONS_')) {
      delete process.env[name]
    }
  }
  Object.assign(process.env, {
    PLT_ICC_SESSION_SECRET: 'notification-test-secret',
    PLT_NOTIFICATIONS_EMAIL_TO: 'ops@example.com',
    PLT_NOTIFICATIONS_SMTP_HOST: 'smtp.example.com',
    PLT_NOTIFICATIONS_EMAIL_FROM: 'icc@example.com',
    PLT_NOTIFICATIONS_SLACK_TOKEN: 'test-token',
    PLT_NOTIFICATIONS_SLACK_CHANNEL: 'C123'
  })
  let capability
  let app
  async function startService () {
    const config = JSON.parse(readFileSync(join(root, 'platformatic.json')))
    config.db.connectionString = databaseUrl
    config.watch = false
    config.server = { logger: { level: 'silent' } }
    capability = await platformaticDb.create(root, config)
    await capability.init()
    app = capability.getApplication()
    await app.ready()
  }
  t.after(async () => {
    if (app?.platformatic?.entities?.notificationSetting) {
      await app.platformatic.entities.notificationSetting.delete({ where: { id: { eq: 1 } } })
    }
    await capability?.stop()
    for (const name of Object.keys(process.env)) {
      if (!(name in originalEnv)) {
        delete process.env[name]
      }
    }
    Object.assign(process.env, originalEnv)
  })
  await startService()

  async function updateSettings (changes) {
    const response = await app.inject({ method: 'PATCH', url: '/settings', headers: adminHeaders, payload: changes })
    assert.equal(response.statusCode, 200, response.body)
    return response.json()
  }
  async function send (changes = {}) {
    return app.inject({ method: 'POST', url: '/internal/notifications', headers: internalHeaders, payload: { ...notification, ...changes } })
  }

  await t.test('environment defaults seed settings without exposing credentials', async () => {
    const response = await app.inject({ url: '/notificationSettings/1', headers: adminHeaders })
    assert.equal(response.statusCode, 200, response.body)
    const { id, ...settings } = response.json()
    assert.equal(String(id), '1')
    assert.deepEqual(settings, {
      providers: [], emailRecipients: ['ops@example.com'], slackChannel: 'C123', minimumLevel: 'info', excludedServices: []
    })
    assert.deepEqual((await send()).json(), { status: 'disabled', deliveries: [] })
    const collection = await app.inject('/notificationSettings')
    assert.equal(collection.statusCode, 200)
    assert.deepEqual(collection.json(), [response.json()])
    assert.equal((await app.inject('/settings')).statusCode, 404)
    const documentation = await app.inject('/documentation/json')
    assert.equal(documentation.statusCode, 200)
    assert.ok(documentation.json().paths['/settings'].patch)
    assert.equal(documentation.json().paths['/settings'].get, undefined)
    assert.ok(documentation.json().paths['/notificationSettings/'].get)
    assert.ok(documentation.json().paths['/notificationSettings/{id}'].get)
    assert.ok(documentation.json().paths['/internal/notifications'])
  })

  await t.test('concurrent initialization inserts a single settings row', async t => {
    const Fastify = require('fastify')
    const fp = require('fastify-plugin')
    const settingsPlugin = require('../plugins/settings')
    const providersPlugin = require('../plugins/providers')
    const entity = app.platformatic.entities.notificationSetting

    await entity.delete({ where: { id: { eq: 1 } } })

    const findSettings = entity.find.bind(entity)
    let emptyReads = 0
    let releaseReads
    const initialReads = new Promise(resolve => { releaseReads = resolve })

    t.mock.method(entity, 'find', async options => {
      const settings = await findSettings(options)

      if (settings.length === 0) {
        emptyReads++

        if (emptyReads === 2) {
          releaseReads()
        }

        await initialReads
      }

      return settings
    })

    await Promise.all([1, 2].map(async () => {
      const replica = Fastify()
      t.after(() => replica.close())

      replica.decorate('platformatic', app.platformatic)
      await replica.register(fp(async replica => {
        replica.decorate('env', app.env)
      }, { name: 'env' }))
      await replica.register(providersPlugin)
      await replica.register(settingsPlugin)
    }))

    assert.equal(emptyReads, 2)
    const settings = await findSettings({})
    assert.equal(settings.length, 1)
    assert.deepEqual(settings[0].emailRecipients, ['ops@example.com'])
  })

  await t.test('settings reads use default routes while writes and publishing remain protected', async () => {
    for (const headers of [{}, { 'x-user': JSON.stringify({ role: 'user', grants: { all: 'admin' } }) }]) {
      assert.equal((await app.inject({ url: '/notificationSettings/1', headers })).statusCode, 200)
      assert.equal((await app.inject({ method: 'PATCH', url: '/settings', headers, payload: { minimumLevel: 'critical' } })).statusCode, 403)
    }
    for (const headers of [{}, adminHeaders, { ...adminHeaders, ...internalHeaders }, { 'x-plt-icc-session-secret': 'wrong' }]) {
      assert.equal((await app.inject({ method: 'POST', url: '/internal/notifications', headers, payload: notification })).statusCode, 403)
    }
  })

  await t.test('generated settings write routes are not registered', async () => {
    for (const url of ['/notificationSettings', '/notificationSettings/1']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await app.inject({ method, url, headers: adminHeaders })
        assert.equal(response.statusCode, 404, `${method} ${url}: ${response.body}`)
      }
    }
  })

  await t.test('invalid settings and notifications are rejected', async () => {
    for (const payload of [{ minimumLevel: 'debug' }, { providers: ['sms'] }, { emailRecipients: ['not-an-email'] }, { excludedServices: [' '] }]) {
      const response = await app.inject({ method: 'PATCH', url: '/settings', headers: adminHeaders, payload })
      assert.equal(response.statusCode, 400, response.body)
    }
    for (const changes of [{ level: 'debug' }, { title: ' ' }, { sourceService: '' }, { message: 'x'.repeat(3501) }]) {
      assert.equal((await send(changes)).statusCode, 400)
    }
  })

  await t.test('the excluded service list is replaced immediately and an empty list allows every service', async t => {
    const calls = []
    t.mock.method(app, 'deliverNotification', async (provider, notification, settings) => calls.push({ provider, notification, settings }))
    await updateSettings({ providers: ['email', 'slack'], minimumLevel: 'warn', excludedServices: ['control-plane'] })
    assert.equal((await send({ level: 'info' })).json().status, 'filtered')
    assert.equal((await send({ sourceService: 'control-plane' })).json().status, 'filtered')
    assert.equal(calls.length, 0)
    assert.equal((await send()).json().status, 'sent')
    assert.equal(calls.length, 2)
    await updateSettings({ emailRecipients: ['new@example.com'], slackChannel: 'C456' })
    await send({ level: 'critical' })
    assert.deepEqual(calls[2].settings.emailRecipients, ['new@example.com'])
    assert.equal(calls[3].settings.slackChannel, 'C456')
    await updateSettings({ excludedServices: ['scaler'] })
    assert.equal((await send({ level: 'critical' })).json().status, 'filtered')
    assert.equal(calls.length, 4)
    assert.equal((await send({ sourceService: 'control-plane' })).json().status, 'sent')

    await updateSettings({ excludedServices: [] })
    assert.equal((await send({ sourceService: 'control-plane', level: 'critical' })).json().status, 'sent')
    assert.equal((await send({ level: 'critical' })).json().status, 'sent')
    assert.equal((await send({ sourceService: 'new-service', level: 'critical' })).json().status, 'sent')
    assert.equal(calls.length, 12)
  })

  await t.test('both providers are attempted concurrently even when one fails', async t => {
    await updateSettings({ excludedServices: [] })
    let releaseEmail
    const emailGate = new Promise(resolve => { releaseEmail = resolve })
    t.mock.method(app, 'deliverNotification', async provider => {
      if (provider === 'email') {
        await emailGate
        throw new Error('SMTP unavailable')
      }
      releaseEmail()
    })
    const response = await send()
    assert.equal(response.statusCode, 502)
    assert.deepEqual(response.json(), { status: 'failed', deliveries: [{ provider: 'email', status: 'failed' }, { provider: 'slack', status: 'sent' }] })
  })

  await t.test('concurrent updates preserve unrelated fields', async () => {
    await Promise.all([updateSettings({ minimumLevel: 'critical' }), updateSettings({ excludedServices: ['scaler'] })])
    const settings = (await app.inject({ url: '/notificationSettings/1', headers: adminHeaders })).json()
    assert.equal(settings.minimumLevel, 'critical')
    assert.deepEqual(settings.excludedServices, ['scaler'])
  })

  await t.test('the shared client reaches the service over HTTP', async t => {
    const Fastify = require('fastify')
    const notificationsPlugin = require('../../../lib/notifications-plugin')
    const client = Fastify()
    const previousUrl = process.env.PLT_NOTIFICATIONS_URL
    process.env.PLT_NOTIFICATIONS_URL = await app.listen({ host: '127.0.0.1', port: 0 })
    t.after(async () => {
      await client.close()
      if (previousUrl === undefined) {
        delete process.env.PLT_NOTIFICATIONS_URL
      } else {
        process.env.PLT_NOTIFICATIONS_URL = previousUrl
      }
    })
    await client.register(notificationsPlugin, { sourceService: 'control-plane' })
    const deliveries = []
    t.mock.method(app, 'deliverNotification', async (provider, notification) => { deliveries.push({ provider, notification }) })
    const delivery = await client.sendNotification({ level: 'critical', title: 'Title', message: 'Message' })
    assert.equal(delivery.status, 'sent')
    assert.equal(deliveries.length, 2)
    assert.equal(deliveries[0].notification.sourceService, 'control-plane')
  })

  await t.test('restart preserves API settings instead of reseeding environment defaults', async () => {
    await capability.stop()
    process.env.PLT_NOTIFICATIONS_EMAIL_TO = 'different@example.com'
    await startService()
    const response = await app.inject({ url: '/notificationSettings/1', headers: adminHeaders })
    assert.equal(response.statusCode, 200, response.body)
    assert.equal(response.json().minimumLevel, 'critical')
    assert.deepEqual(response.json().emailRecipients, ['new@example.com'])
    assert.deepEqual(response.json().excludedServices, ['scaler'])
  })
})
