'use strict'

const fp = require('fastify-plugin')

// Demo-seed route — transport only: the schema + a thin handler over the seed plugin's
// decorator (plugins/seed.js owns the lookup, writes and recomputation). Destructive;
// whitelisted only when PLT_SCALER_SEED_API_ENABLED is set.

const bodySchema = {
  type: 'object',
  required: ['applicationName', 'windows'],
  properties: {
    applicationName: { type: 'string' },
    replace: { type: 'boolean', default: true },
    windows: {
      type: 'array',
      items: {
        type: 'object',
        required: ['slotStart', 'slotEnd', 'slotOfDay', 'pods'],
        properties: {
          slotStart: { type: 'string' },
          slotEnd: { type: 'string' },
          slotOfDay: { type: 'integer' },
          localSlotOfDay: { type: 'integer' },
          pods: { type: 'integer' },
          // the day-by-day replayed frozen forecast, if any
          prediction: { type: ['integer', 'null'] }
        }
      }
    }
  }
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  app.post('/applications/seed', {
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: bodySchema },
    handler: async (req) => app.seedApplicationWindows(req.body)
  })
}, { name: 'seed-routes', dependencies: ['seed'] })
