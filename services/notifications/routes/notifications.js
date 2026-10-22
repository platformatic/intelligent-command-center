'use strict'

const deliverySchema = {
  type: 'object',
  required: ['status', 'deliveries'],
  properties: {
    status: { type: 'string', enum: ['sent', 'failed', 'filtered', 'disabled'] },
    deliveries: {
      type: 'array',
      items: {
        type: 'object',
        required: ['provider', 'status'],
        properties: {
          provider: { type: 'string', enum: ['email', 'slack'] },
          status: { type: 'string', enum: ['sent', 'failed'] }
        }
      }
    }
  }
}

module.exports = async function (app) {
  app.post('/internal/notifications', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['sourceService', 'level', 'title', 'message'],
        properties: {
          sourceService: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', maxLength: 80 },
          level: { type: 'string', enum: ['info', 'warn', 'critical'] },
          title: { type: 'string', pattern: '\\S', maxLength: 200 },
          message: { type: 'string', pattern: '\\S', maxLength: 3500 }
        }
      },
      response: { 200: deliverySchema, 502: deliverySchema }
    },
    preHandler: async req => req.assertNotificationService()
  }, async (req, reply) => {
    const notification = req.body
    const delivery = await app.sendNotification(notification)

    if (delivery.status === 'failed') {
      reply.code(502)
    }

    return delivery
  })
}
