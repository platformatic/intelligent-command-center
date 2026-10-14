'use strict'

const fp = require('fastify-plugin')

const seedAppTimeWindowsBodySchema = {
  type: 'object',
  required: ['applicationName', 'windows'],
  properties: {
    applicationName: { type: 'string' },
    replace: { type: 'boolean', default: true },
    maxPods: { type: 'integer', minimum: 1 },
    windows: {
      type: 'array',
      items: {
        type: 'object',
        // `pods` is optional: a window without it seeds no history row, only its prediction —
        // a hole in the recorded history (ICC down, a failed collection) the planner draws as such.
        required: ['slotStart', 'slotEnd', 'slotOfDay'],
        properties: {
          slotStart: { type: 'string' },
          slotEnd: { type: 'string' },
          slotOfDay: { type: 'integer' },
          localSlotOfDay: { type: 'integer' },
          pods: { type: 'integer' },
          actualPods: { type: 'integer' },
          prediction: { type: ['integer', 'null'] }
        }
      }
    }
  }
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return
  if (!app.env.PLT_SCALER_SEED_API_ENABLED) return

  app.post('/applications/seed', {
    bodyLimit: 16 * 1024 * 1024,
    schema: { body: seedAppTimeWindowsBodySchema },
    handler: async (request) => app.seedAppTimeWindows(request.body)
  })
}, { name: 'seed-routes', dependencies: ['seed'] })
