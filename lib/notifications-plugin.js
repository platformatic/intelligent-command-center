'use strict'

const fp = require('fastify-plugin')
const errors = require('./errors')
const { request } = require('undici')
const { urlFor } = require('./clients-plugin')

module.exports = fp(async function (app, opts) {
  const sourceService = opts.sourceService
  if (typeof sourceService !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(sourceService)) {
    throw new errors.InvalidNotificationSourceError()
  }
  const secret = process.env.PLT_ICC_SESSION_SECRET

  if (!secret) {
    throw new errors.MissingNotificationSecretError()
  }

  const url = urlFor('notifications')
  const timeout = opts.timeout ?? 30000
  const pendingDeliveries = new Set()
  let isClosing = false

  app.decorate('sendNotification', async function (notification) {
    if (isClosing) {
      throw new errors.NotificationsShuttingDownError()
    }

    const delivery = sendNotification(notification)
    pendingDeliveries.add(delivery)
    try {
      return await delivery
    } finally {
      pendingDeliveries.delete(delivery)
    }
  })

  async function sendNotification (notification) {
    const { statusCode, body } = await request(`${url}/internal/notifications`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-plt-icc-session-secret': secret
      },
      body: JSON.stringify({ ...notification, sourceService }),
      signal: AbortSignal.timeout(timeout)
    })

    const delivery = await body.json()

    if (statusCode !== 200) {
      const error = new errors.NotificationRequestFailedError(statusCode)
      error.statusCode = statusCode
      error.deliveries = delivery.deliveries
      throw error
    }

    return delivery
  }

  app.addHook('onClose', async () => {
    isClosing = true
    await Promise.allSettled([...pendingDeliveries])
  })
}, { name: 'icc-notifications' })
