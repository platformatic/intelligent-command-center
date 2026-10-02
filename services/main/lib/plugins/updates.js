'use strict'

const mqemmiter = require('mqemitter-redis')
const fp = require('fastify-plugin')
const { validate } = require('../watt-websocket-schemas')
const { can, canReadAllApplications } = require('../../../../lib/permissions')

// How long a connection keeps its principal before the next update triggers a
// refresh, so team and role changes reach open sockets.
const PRINCIPAL_TTL = 30_000

// The application an ICC UI update is about. Producers set it at the top level
// or, for older messages, in `data`.
function applicationIdOf (message) {
  return message.applicationId ?? message.data?.applicationId ?? null
}

// A user connection receives an application update only with `app:read` on it.
// Updates explicitly marked `scope: 'global'` go to principals that can read
// every Watt. An update with neither is not broadcast to users.
function canReceive (principal, message) {
  const applicationId = applicationIdOf(message)
  if (applicationId) return can(principal, 'app:read', applicationId)
  if (message.scope === 'global') return canReadAllApplications(principal)
  // A content-free signal (for example "access changed") for every logged-in
  // session. The receiver reloads through the API, which applies its grants.
  if (message.scope === 'authenticated') return true
  return false
}

async function plugin (app) {
  const mq = mqemmiter({
    connectionString: app.config.PLT_ICC_VALKEY_CONNECTION_STRING,
    keyPrefix: 'updates'
  })

  app.addHook('onClose', async () => {
    await new Promise((resolve) => mq.close(resolve))
  })

  app.decorate('registerUpdates', async (connection, opts = {}) => {
    let namespace = opts.namespace || ''
    if (namespace.endsWith('/')) {
      namespace = namespace.slice(0, -1)
    }

    // A user connection (the ICC UI) carries its principal; machine
    // connections are already scoped to one application by their namespace.
    let principal = opts.principal ?? null
    let principalLoadedAt = Date.now()
    let refreshing = null

    function refreshPrincipal () {
      if (!opts.refreshPrincipal || refreshing || Date.now() - principalLoadedAt < PRINCIPAL_TTL) return
      refreshing = opts.refreshPrincipal()
        .then((fresh) => {
          principal = fresh
          principalLoadedAt = Date.now()
          if (!fresh) connection.close()
        })
        .catch((err) => {
          app.log.warn({ err }, 'Failed to refresh the updates websocket principal')
        })
        .finally(() => { refreshing = null })
    }

    const subscriber = (message, callback) => {
      if (message.topic.startsWith(namespace)) {
        message.topic = message.topic.slice(namespace.length + 1)
      }
      if (opts.principal !== undefined) {
        refreshPrincipal()
        if (!principal || !canReceive(principal, message)) {
          if (!applicationIdOf(message) && !message.scope) {
            app.log.warn({ topic: message.topic, type: message.type }, 'Dropped an unclassified update without applicationId')
          }
          callback()
          return
        }
      }
      connection.send(JSON.stringify(message))
      callback()
    }
    const ack = () => {
      connection.send(JSON.stringify({ command: 'ack' }))
    }

    const topicList = new Set()

    connection.on('message', async (message) => {
      try {
        message = JSON.parse(message.toString())
      } catch {
        app.log.warn('Received malformed updates websocket frame')
        return
      }

      // Replies to the commands ICC sent to the pod travel on the same socket:
      // they carry a requestId and are correlated by the watt-requests plugin.
      if (message.requestId !== undefined) {
        return
      }

      const validationError = validate('subscription', message)
      if (validationError) {
        app.log.warn({ validationError }, 'Received an invalid updates websocket frame')
        return
      }

      const topic = getTopicName(message.topic, namespace)
      switch (message.command) {
        case 'subscribe':
          mq.on(topic, subscriber, ack)
          topicList.add(topic)
          break
        case 'unsubscribe':
          topicList.delete(topic)
          mq.removeListener(topic, subscriber, ack)
          break
        default:
          app.log.error({ message }, 'Unknown command for updates websocket.')
          break
      }
    })

    connection.on('close', () => {
      topicList.forEach(topic => {
        mq.removeListener(topic, subscriber)
      })
      app.log.debug('Connection closed.')
    })
  })

  app.decorate('emitUpdate', (message, opts = {}) => {
    let namespace = opts.namespace || ''
    if (namespace.endsWith('/')) {
      namespace = namespace.slice(0, -1)
    }

    const topic = getTopicName(message.topic, namespace)
    mq.emit({ ...message, topic })
  })

  function getTopicName (topic, namespace) {
    if (!namespace || topic.startsWith(namespace)) {
      return topic
    }
    // Remove double slashes
    return `${namespace}/${topic}`.replace(/\/\//g, '/')
  }
}

module.exports = fp(plugin, {
  name: 'updates'
})
module.exports.canReceive = canReceive
