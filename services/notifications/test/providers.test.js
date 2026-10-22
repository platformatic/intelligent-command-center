'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const Fastify = require('fastify')
const fp = require('fastify-plugin')
const nodemailer = require('nodemailer')
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = require('undici')
const providersPlugin = require('../plugins/providers')

const notification = { sourceService: 'scaler', level: 'warn', title: 'Capacity', message: 'Almost full' }
const settings = { providers: ['email', 'slack'], emailRecipients: ['ops@example.com'], slackChannel: 'C123' }

async function buildApp (t, overrides = {}) {
  const app = Fastify()
  t.after(() => app.close())
  await app.register(fp(async app => {
    app.decorate('env', {
      PLT_NOTIFICATIONS_ENABLED: true,
      PLT_NOTIFICATIONS_SMTP_HOST: 'smtp.example.com',
      PLT_NOTIFICATIONS_SMTP_PORT: 465,
      PLT_NOTIFICATIONS_SMTP_SECURE: true,
      PLT_NOTIFICATIONS_SMTP_REQUIRE_TLS: true,
      PLT_NOTIFICATIONS_SMTP_USER: 'smtp-user',
      PLT_NOTIFICATIONS_SMTP_PASSWORD: 'smtp-password',
      PLT_NOTIFICATIONS_EMAIL_FROM: 'icc@example.com',
      PLT_NOTIFICATIONS_SLACK_TOKEN: 'test-token',
      PLT_NOTIFICATIONS_TIMEOUT: 100,
      ...overrides
    })
  }, { name: 'env' }))
  await app.register(providersPlugin)
  return app
}

function mockSlack (t) {
  const previousDispatcher = getGlobalDispatcher()
  const dispatcher = new MockAgent()
  dispatcher.disableNetConnect()
  setGlobalDispatcher(dispatcher)
  t.after(async () => {
    setGlobalDispatcher(previousDispatcher)
    await dispatcher.close()
  })
  return dispatcher.get('https://slack.com')
}

test('email uses SMTP configuration and the current recipient list', async t => {
  const messages = []
  const createTransport = nodemailer.createTransport.bind(nodemailer)
  const transport = createTransport({ streamTransport: true, buffer: true })
  const createTransportMock = t.mock.method(nodemailer, 'createTransport', options => ({
    sendMail: async message => {
      messages.push(await transport.sendMail(message))
      return { rejected: [] }
    }
  }))
  const app = await buildApp(t)
  for (const level of ['info', 'warn', 'critical']) {
    await app.deliverNotification('email', { ...notification, level }, settings)
  }
  await app.deliverNotification('email', notification, { ...settings, emailRecipients: ['new@example.com'] })
  assert.equal(createTransportMock.mock.callCount(), 1)
  const options = createTransportMock.mock.calls[0].arguments[0]
  assert.equal(options.host, 'smtp.example.com')
  assert.equal(options.port, 465)
  assert.equal(options.secure, true)
  assert.equal(options.requireTLS, true)
  assert.deepEqual(options.auth, { user: 'smtp-user', pass: 'smtp-password' })
  assert.equal(options.connectionTimeout, 100)
  assert.match(messages[0].message.toString(), /Subject: \[Info\] Capacity/)
  assert.match(messages[2].message.toString(), /Subject: \[Critical\] Capacity/)
  assert.match(messages[0].message.toString(), /Content-Type: multipart\/alternative/)
  assert.match(messages[0].message.toString(), /Content-Type: text\/html/)
  assert.match(messages[0].message.toString(), /Content-Type: text\/plain/)
  assert.deepEqual(messages[3].envelope.to, ['new@example.com'])
})

test('email reports partial recipient rejection', async t => {
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async () => ({ rejected: ['ops@example.com'] }) }))
  const app = await buildApp(t)
  await assert.rejects(app.deliverNotification('email', notification, settings), {
    code: 'PLT_NOTIFICATIONS_EMAIL_RECIPIENTS_REJECTED',
    statusCode: 502
  })
})

test('Slack receives source, severity, token, and the current destination', async t => {
  const slack = mockSlack(t)
  let payload
  slack.intercept({ path: '/api/chat.postMessage', method: 'POST', headers: { authorization: 'Bearer test-token' } })
    .reply(200, request => {
      payload = JSON.parse(request.body)
      return { ok: true }
    })
  const app = await buildApp(t)
  await app.deliverNotification('slack', notification, { ...settings, slackChannel: 'C456' })
  assert.equal(payload.channel, 'C456')
  assert.equal(payload.text, '🟠 Warning · Service: scaler\nCapacity\nAlmost full')
  assert.equal(payload.blocks[0].elements[0].text, '🟠 Warning · Service: scaler')
  assert.deepEqual(payload.blocks[1].elements[0].elements, [
    { type: 'text', text: 'Capacity', style: { bold: true } }
  ])
  assert.deepEqual(payload.blocks[1].elements[1].elements, [
    { type: 'text', text: 'Almost full' }
  ])
  assert.equal(payload.mrkdwn, false)
  assert.equal(payload.unfurl_links, false)
})

test('Slack preserves long titles and bodies as literal text for each severity', async t => {
  const slack = mockSlack(t)
  const app = await buildApp(t)
  const title = '<!channel> *literal* '.padEnd(200, 'x')
  const message = '<@U123> & details\n'.padEnd(3500, 'y')

  for (const [level, label] of [['info', '🔵 Info'], ['warn', '🟠 Warning'], ['critical', '🔴 Critical']]) {
    let payload
    slack.intercept({ path: '/api/chat.postMessage', method: 'POST' }).reply(200, request => {
      payload = JSON.parse(request.body)
      return { ok: true }
    })

    await app.deliverNotification('slack', { ...notification, level, title, message }, settings)

    assert.equal(payload.blocks[0].elements[0].text, `${label} · Service: scaler`)
    assert.deepEqual(payload.blocks[1].elements[0].elements, [
      { type: 'text', text: title, style: { bold: true } }
    ])
    assert.deepEqual(payload.blocks[1].elements[1].elements, [
      { type: 'text', text: message }
    ])
    assert.equal(payload.text, `${label} · Service: scaler\n${title}\n${message}`)
  }
})

test('Slack HTTP failures, API failures, and malformed responses reject delivery', async t => {
  for (const [statusCode, body, message] of [
    [429, {}, /HTTP 429/],
    [200, { ok: false, error: 'channel_not_found' }, /channel_not_found/],
    [200, 'invalid-json', /JSON/]
  ]) {
    await t.test(String(body.error || statusCode), async t => {
      mockSlack(t).intercept({ path: '/api/chat.postMessage', method: 'POST' }).reply(statusCode, body)
      const app = await buildApp(t)
      await assert.rejects(app.deliverNotification('slack', notification, settings), message)
    })
  }
})

test('Slack requests time out', async t => {
  mockSlack(t).intercept({ path: '/api/chat.postMessage', method: 'POST' }).reply(200, { ok: true }).delay(100)
  const app = await buildApp(t, { PLT_NOTIFICATIONS_TIMEOUT: 10 })
  await assert.rejects(app.deliverNotification('slack', notification, settings))
})

test('only enabled providers require credentials and recipients', async t => {
  const app = await buildApp(t, { PLT_NOTIFICATIONS_SMTP_HOST: '', PLT_NOTIFICATIONS_SLACK_TOKEN: '' })
  assert.doesNotThrow(() => app.validateNotificationProviders({ ...settings, providers: [] }))
  assert.throws(() => app.validateNotificationProviders({ ...settings, providers: ['email'] }), {
    code: 'PLT_NOTIFICATIONS_EMAIL_NOT_CONFIGURED',
    statusCode: 400
  })
  assert.throws(() => app.validateNotificationProviders({ ...settings, providers: ['slack'] }), {
    code: 'PLT_NOTIFICATIONS_SLACK_NOT_CONFIGURED',
    statusCode: 400
  })
})
