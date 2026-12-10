'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

const schema = {
  type: 'object',
  required: [
    'PLT_USER_MANAGER_SESSION_SECRET_KEY'
  ],

  properties: {
    PLT_USER_MANAGER_SESSION_SECRET_KEY: { type: 'string' },
    PLT_USER_MANAGER_SUPER_ADMIN_EMAIL: { type: 'string' },
    // OIDC login (docs/oidc-login-design.md). The bootstrap lists apply only
    // while it is enabled.
    PLT_SSO_ENABLED: { type: 'boolean', default: false },
    PLT_SSO_SUPER_ADMIN_EMAILS: { type: 'string' },
    PLT_SSO_SUPER_ADMIN_IDS: { type: 'string' },
    PLT_USER_MANAGER_SEND_INVITE_EMAILS: { type: 'string', default: 'false' },
    PLT_RESEND_API_KEY: { type: 'string' },
    PLT_MAIN_SERVICE_URL: { type: 'string', default: 'http://main.plt.local' }
  }
}

const fastifyEnvOpts = {
  schema,
  confKey: 'config',
  dotenv: true
}

async function envPlugin (fastify) {
  fastify.register(fastifyEnv, fastifyEnvOpts)
}

module.exports = fp(envPlugin, { name: 'config' })
