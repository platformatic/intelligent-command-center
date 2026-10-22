'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

module.exports = fp(async function (app) {
  await app.register(fastifyEnv, {
    confKey: 'env',
    schema: {
      type: 'object',
      required: ['PLT_ICC_SESSION_SECRET'],
      properties: {
        PLT_ICC_SESSION_SECRET: { type: 'string', minLength: 1 },
        PLT_NOTIFICATIONS_ENABLED: { type: 'boolean', default: true },
        PLT_NOTIFICATIONS_PROVIDERS: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_TIMEOUT: { type: 'integer', minimum: 1, maximum: 2147483647, default: 10000 },
        PLT_NOTIFICATIONS_SMTP_HOST: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_SMTP_PORT: { type: 'integer', minimum: 1, maximum: 65535, default: 587 },
        PLT_NOTIFICATIONS_SMTP_SECURE: { type: 'boolean', default: false },
        PLT_NOTIFICATIONS_SMTP_REQUIRE_TLS: { type: 'boolean', default: true },
        PLT_NOTIFICATIONS_SMTP_USER: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_SMTP_PASSWORD: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_EMAIL_FROM: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_EMAIL_TO: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_SLACK_TOKEN: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_SLACK_CHANNEL: { type: 'string', default: '' },
        PLT_NOTIFICATIONS_MINIMUM_LEVEL: { type: 'string', enum: ['info', 'warn', 'critical'], default: 'info' },
        PLT_NOTIFICATIONS_EXCLUDED_SERVICES: { type: 'string', default: '' }
      }
    }
  })
}, { name: 'env' })
