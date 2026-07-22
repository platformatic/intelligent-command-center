'use strict'

const fp = require('fastify-plugin')

const customSchedule = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    applicationId: { type: 'string' },
    name: { type: ['string', 'null'] },
    dtstart: { type: 'string' },
    dtend: { type: 'string' },
    rrule: { type: ['string', 'null'] },
    timezone: { type: 'string' },
    minPods: { type: 'integer' },
    status: { type: 'string' },
    endedAt: { type: ['string', 'null'] },
    createdAt: { type: 'string' }
  }
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') return

  // Cancel intentionally has no route here — the UNIFIED /suggestions/:id/cancel covers both
  // sources (the feed mixes them under one id space).
  app.post('/applications/:applicationId/custom-schedules', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          dtstart: { type: 'string' },
          dtend: { type: 'string' },
          rrule: { type: ['string', 'null'] },
          timezone: { type: 'string' },
          minPods: { type: 'integer' }
        },
        required: ['dtstart', 'dtend', 'minPods']
      },
      response: { 200: customSchedule }
    },
    handler: async (req) => app.createCustomSchedule(req.params.applicationId, req.body)
  })
}, { name: 'custom-schedules-routes', dependencies: ['custom-schedules'] })
