'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

const schema = {
  type: 'object',
  required: [
    'DEV',
    'PLT_MAIN_URL',
    'PLT_ICC_VALKEY_CONNECTION_STRING'
  ],

  properties: {
    DEV: { type: 'boolean' },
    DEV_K8S: { type: 'boolean', default: false },
    PLT_MAIN_URL: { type: 'string' },
    PLT_SCALER_URL: { type: 'string', default: 'http://scaler.plt.local' },
    PLT_ICC_VALKEY_CONNECTION_STRING: { type: 'string' },
    PLT_APPLICATION_COMMAND_TIMEOUT: { type: 'integer', default: 5000 },
    PLT_APPLICATION_COMMAND_TTL: { type: 'integer', default: 60000 },
    // How long a pod is given to report the result of a command it accepted.
    // Unlike the two above, this covers the execution of the job itself.
    PLT_APPLICATION_COMMAND_RESULT_TIMEOUT: { type: 'integer', default: 900000 },
    PLT_CRON_URL: { type: 'string', default: 'http://cron.plt.local' },
    PLT_CONTROL_PLANE_URL: { type: 'string', default: 'http://control-plane.plt.local' },
    PLT_MACHINIST_PROVIDER: { type: 'string', enum: ['k8s', 'ecs'], default: 'k8s' },
    PLT_DISABLE_MACHINE_AUTH: { type: 'boolean', default: false },
    K8S_TOKEN_PATH: { type: 'string', default: '/var/run/secrets/kubernetes.io/serviceaccount/token' },
    K8S_CA_CERT_PATH: { type: 'string', default: '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt' },
    PLT_FEATURE_CACHE: { type: 'boolean', default: false },
    PLT_FEATURE_CACHE_RECOMMENDATIONS: { type: 'boolean', default: false },
    PLT_FEATURE_RISK_SERVICE_DUMP: { type: 'boolean', default: false },
    PLT_FEATURE_FFC: { type: 'boolean', default: false },
    PLT_FEATURE_SKEW_PROTECTION: { type: 'boolean', default: false },
    PLT_FEATURE_INVITE_USERS: { type: 'boolean', default: false },
    PLT_SCALER_ALGORITHM_VERSION: { type: 'string', default: 'v1' },
    PLT_WORKFLOW_URL: { type: 'string', default: '' },
    PLT_APPS_DOMAIN: { type: 'string', default: '' },
    // OIDC login, docs/oidc-login-design.md
    PLT_SSO_ENABLED: { type: 'boolean', default: false },
    PLT_SSO_PROTOCOL: { type: 'string', default: 'oidc' },
    PLT_SSO_CONNECTION_ID: { type: 'string' },
    PLT_SSO_ISSUER: { type: 'string' },
    PLT_SSO_OIDC_CLIENT_ID: { type: 'string' },
    PLT_SSO_OIDC_CLIENT_SECRET: { type: 'string' },
    PLT_SSO_OIDC_SCOPES: { type: 'string' },
    PLT_SSO_OIDC_TOKEN_AUTH_METHOD: { type: 'string' },
    PLT_SSO_OIDC_DISCOVERY_URL: { type: 'string' },
    PLT_SSO_USERNAME_CLAIM: { type: 'string' },
    PLT_SSO_EMAIL_CLAIM: { type: 'string' },
    PLT_SSO_REQUIRE_VERIFIED_EMAIL: { type: 'boolean', default: true },
    PLT_SSO_SUPER_ADMIN_EMAILS: { type: 'string' },
    PLT_SSO_CORRELATION_LOGIN_CLAIM: { type: 'string' },
    PLT_ICC_TIME_FORMAT: { type: 'string', enum: ['12h', '24h'], default: '24h' }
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
