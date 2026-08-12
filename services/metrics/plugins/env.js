'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

const schema = {
  type: 'object',
  required: [
    'PLT_METRICS_PROMETHEUS_URL'
  ],

  properties: {
    PLT_METRICS_PROMETHEUS_URL: { type: 'string' },
    PLT_MACHINIST_PROVIDER: { type: 'string', enum: ['k8s', 'ecs'], default: 'k8s' }
  }
}

const fastifyEnvOpts = {
  schema,
  confKey: 'env',
  dotenv: true
}

async function envPlugin (fastify) {
  fastify.register(fastifyEnv, fastifyEnvOpts)
}

module.exports = fp(envPlugin, { name: 'env' })
