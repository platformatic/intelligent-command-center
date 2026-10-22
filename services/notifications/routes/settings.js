'use strict'

const settingsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['providers', 'emailRecipients', 'slackChannel', 'minimumLevel', 'excludedServices'],
  properties: {
    providers: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['email', 'slack'] } },
    emailRecipients: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
    slackChannel: { type: 'string' },
    minimumLevel: { type: 'string', enum: ['info', 'warn', 'critical'] },
    excludedServices: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } }
  }
}

module.exports = async function (app) {
  app.patch('/settings', {
    schema: {
      body: { ...settingsSchema, required: [], minProperties: 1 },
      response: { 200: settingsSchema }
    },
    preHandler: async req => req.assertNotificationSettings()
  }, async req => {
    const changes = req.body
    return app.saveNotificationSettings(changes)
  })
}
