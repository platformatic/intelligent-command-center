'use strict'

const mqemmiter = require('mqemitter-redis')
const fp = require('fastify-plugin')
const { validate } = require('../watt-websocket-schemas')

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

    const subscriber = (message, callback) => {
      if (message.topic.startsWith(namespace)) {
        message.topic = message.topic.slice(namespace.length + 1)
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
