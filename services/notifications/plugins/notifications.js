'use strict'

const fp = require('fastify-plugin')

const LEVELS = { info: 0, warn: 1, critical: 2 }

module.exports = fp(async function (app) {
  const isEnabled = app.env.PLT_NOTIFICATIONS_ENABLED

  app.decorate('sendNotification', async function (notification) {
    if (!isEnabled) {
      return { status: 'disabled', deliveries: [] }
    }

    const settings = await app.getNotificationSettings()
    const { sourceService, level } = notification

    const isBelowMinimumLevel = LEVELS[level] < LEVELS[settings.minimumLevel]
    const isServiceExcluded = settings.excludedServices.includes(sourceService)

    if (isBelowMinimumLevel || isServiceExcluded) {
      return { status: 'filtered', deliveries: [] }
    }

    const attempts = await Promise.allSettled(settings.providers.map(
      provider => app.deliverNotification(provider, notification, settings)
    ))

    const deliveries = []
    let hasFailures = false

    for (let index = 0; index < attempts.length; index++) {
      const attempt = attempts[index]
      const provider = settings.providers[index]

      if (attempt.status === 'rejected') {
        hasFailures = true
        app.log.error({ err: attempt.reason, provider, sourceService }, 'Notification delivery failed')
      }

      const status = attempt.status === 'fulfilled' ? 'sent' : 'failed'
      deliveries.push({ provider, status })
    }

    const status = hasFailures ? 'failed' : (deliveries.length > 0 ? 'sent' : 'disabled')
    return { status, deliveries }
  })
}, { name: 'notifications', dependencies: ['notification-settings', 'notification-providers'] })
