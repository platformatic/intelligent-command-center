'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')

module.exports = fp(async function (app) {
  const { db, sql, entities } = app.platformatic
  const entity = entities.notificationSetting
  const env = app.env

  function validateSettings (settings) {
    if (settings.providers.some(provider => !['email', 'slack'].includes(provider))) {
      throw new errors.InvalidProviders()
    }
    for (const email of settings.emailRecipients) {
      if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(email)) {
        throw new errors.InvalidEmailRecipient()
      }
    }
    for (const service of settings.excludedServices) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(service)) {
        throw new errors.InvalidSourceService()
      }
    }
    app.validateNotificationProviders(settings)
  }

  async function getSettings (tx) {
    const [settings] = await entity.find({
      where: { id: { eq: 1 } },
      tx
    })
    return settings
  }

  async function saveSettings (settings, tx) {
    const input = { id: 1, ...settings }
    return entity.save({ input, tx })
  }

  let settings = await getSettings()
  if (!settings) {
    const defaultSettings = {
      providers: parseList(env.PLT_NOTIFICATIONS_PROVIDERS),
      emailRecipients: parseList(env.PLT_NOTIFICATIONS_EMAIL_TO),
      slackChannel: env.PLT_NOTIFICATIONS_SLACK_CHANNEL,
      minimumLevel: env.PLT_NOTIFICATIONS_MINIMUM_LEVEL,
      excludedServices: parseList(env.PLT_NOTIFICATIONS_EXCLUDED_SERVICES)
    }
    validateSettings(defaultSettings)

    const { providers, emailRecipients, excludedServices } = defaultSettings

    const insertedSettings = await db.query(sql`
      INSERT INTO notification_settings (
        id, providers, email_recipients, slack_channel, minimum_level, excluded_services
      ) VALUES (
        1, ${providers}, ${emailRecipients}, ${defaultSettings.slackChannel},
        ${defaultSettings.minimumLevel}, ${excludedServices}
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `)

    settings = insertedSettings.length > 0 ? defaultSettings : await getSettings()
  }

  validateSettings(settings)

  app.decorate('getNotificationSettings', getSettings)
  app.decorate('saveNotificationSettings', async function (changes) {
    return db.tx(async tx => {
      // Concurrent PATCH requests must merge with the latest committed settings.
      await tx.query(sql`SELECT id FROM notification_settings WHERE id = 1 FOR UPDATE`)
      const settings = await getSettings(tx)
      const updatedSettings = { ...settings, ...changes }

      validateSettings(updatedSettings)

      return saveSettings(updatedSettings, tx)
    })
  })
}, { name: 'notification-settings', dependencies: ['env', 'notification-providers'] })

function parseList (value) {
  return [...new Set(value.split(',').map(item => item.trim()).filter(Boolean))]
}
