'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')
const nodemailer = require('nodemailer')
const { request } = require('undici')
const { buildEmailNotification } = require('../lib/email-notification')

module.exports = fp(async function (app) {
  const env = app.env
  const isEnabled = env.PLT_NOTIFICATIONS_ENABLED
  const timeout = env.PLT_NOTIFICATIONS_TIMEOUT
  const host = env.PLT_NOTIFICATIONS_SMTP_HOST
  const from = env.PLT_NOTIFICATIONS_EMAIL_FROM
  const user = env.PLT_NOTIFICATIONS_SMTP_USER
  const pass = env.PLT_NOTIFICATIONS_SMTP_PASSWORD
  const token = env.PLT_NOTIFICATIONS_SLACK_TOKEN

  const deliverNotificationByProvider = {
    email: deliverEmailNotification,
    slack: deliverSlackNotification
  }

  app.decorate('validateNotificationProviders', function (settings) {
    if (!isEnabled) {
      return
    }

    if (settings.providers.includes('email')) {
      if (!host || !from || settings.emailRecipients.length === 0) {
        throw new errors.EmailNotConfigured()
      }

      if (Boolean(user) !== Boolean(pass)) {
        throw new errors.InvalidSmtpCredentials()
      }
    }

    if (settings.providers.includes('slack') && (!token || !settings.slackChannel.trim())) {
      throw new errors.SlackNotConfigured()
    }
  })

  app.decorate('deliverNotification', async function (provider, notification, settings) {
    return deliverNotificationByProvider[provider](notification, settings)
  })

  let transport
  async function deliverEmailNotification (notification, settings) {
    const { subject, text, html } = buildEmailNotification(notification)

    if (!transport) {
      transport = nodemailer.createTransport({
        host,
        port: env.PLT_NOTIFICATIONS_SMTP_PORT,
        secure: env.PLT_NOTIFICATIONS_SMTP_SECURE,
        requireTLS: env.PLT_NOTIFICATIONS_SMTP_REQUIRE_TLS,
        auth: user ? { user, pass } : undefined,
        connectionTimeout: timeout,
        greetingTimeout: timeout,
        socketTimeout: timeout,
        dnsTimeout: timeout,
        disableFileAccess: true,
        disableUrlAccess: true
      })
    }

    const delivery = await transport.sendMail({
      from,
      to: settings.emailRecipients,
      subject,
      text,
      html
    })

    if (delivery.rejected?.length > 0) {
      throw new errors.EmailRecipientsRejected()
    }
  }

  async function deliverSlackNotification (notification, settings) {
    const { level, sourceService, title, message } = notification
    const severityLabels = { info: '🔵 Info', warn: '🟠 Warning', critical: '🔴 Critical' }
    const metadata = `${severityLabels[level]} · Service: ${sourceService}`
    const text = `${metadata}\n${title}\n${message}`
    const blocks = [
      {
        type: 'context',
        elements: [{ type: 'plain_text', text: metadata }]
      },
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: title, style: { bold: true } }]
          },
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: message }]
          }
        ]
      }
    ]

    const { statusCode, body } = await request('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({
        channel: settings.slackChannel,
        text,
        blocks,
        mrkdwn: false,
        parse: 'none',
        unfurl_links: false,
        unfurl_media: false
      }),
      signal: AbortSignal.timeout(timeout),
      headersTimeout: timeout,
      bodyTimeout: timeout
    })

    if (statusCode !== 200) {
      await body.dump()
      throw new errors.SlackRequestFailed(statusCode)
    }

    const response = await body.json()

    if (response.ok !== true) {
      throw new errors.SlackNotificationRejected(response.error || 'unknown_error')
    }
  }
}, { name: 'notification-providers', dependencies: ['env'] })
