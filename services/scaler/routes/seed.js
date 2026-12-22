'use strict'

const fp = require('fastify-plugin')

const seedAppTimeWindowsBodySchema = {
  type: 'object',
  required: ['applicationName', 'windows'],
  properties: {
    applicationName: { type: 'string' },
    replace: { type: 'boolean', default: true },
    maxPods: { type: 'integer', minimum: 1 },
    // the suggestions to apply, as schedules, once the seeded history has produced them
    applied: {
      type: 'array',
      items: {
        type: 'object',
        required: ['timeWindowNumber', 'rrule'],
        properties: {
          timeWindowNumber: { type: 'integer' },
          rrule: { type: 'string' },
          minPods: { type: 'integer' }
        }
      }
    },
    windows: {
      type: 'array',
      items: {
        type: 'object',
        // `pods` is optional: a window without it seeds no history row — a hole in the recorded
        // history (ICC down, a failed collection) the planner draws as such.
        required: ['slotStart', 'slotEnd', 'slotOfDay'],
        properties: {
          slotStart: { type: 'string' },
          slotEnd: { type: 'string' },
          slotOfDay: { type: 'integer' },
          localSlotOfDay: { type: 'integer' },
          pods: { type: 'integer' },
          actualPods: { type: 'integer' },
          // the minimum in force in the window, when it was not the application's own
          setMinPods: { type: 'integer' },
          // the max ELU (0–1), heap (bytes) and requests per second across the application's
          // services
          elu: { type: 'number', minimum: 0, maximum: 1 },
          heap: { type: 'number', minimum: 0 },
          rps: { type: 'number', minimum: 0 }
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
