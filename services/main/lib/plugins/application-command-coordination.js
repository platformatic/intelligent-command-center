'use strict'

const { randomUUID } = require('node:crypto')
const fp = require('fastify-plugin')
const Valkey = require('iovalkey')
const { NoActiveApplicationConnectionError, NoActiveMachineConnectionError } = require('../errors')

const RENEW_CLAIM_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('PEXPIRE', KEYS[1], ARGV[2])
  end
  return 0
`

const RELEASE_CLAIM_SCRIPT = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`

const COMPLETE_COMMAND_SCRIPT = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then
    return 0
  end
  redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
  redis.call('ZREM', KEYS[3], ARGV[4])
  redis.call('DEL', KEYS[4])
  redis.call('DEL', KEYS[1])
  return 1
`

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = fp(async function (fastify) {
  const instanceId = randomUUID()
  const commandTimeout = fastify.config.PLT_APPLICATION_COMMAND_TIMEOUT
  const commandTtl = fastify.config.PLT_APPLICATION_COMMAND_TTL
  const leaseDuration = Math.max(100, Math.min(commandTimeout, Math.floor(commandTtl / 4)))
  const pollInterval = Math.max(50, Math.floor(leaseDuration / 2))
  const connectionString = fastify.config.PLT_ICC_VALKEY_CONNECTION_STRING
  const client = new Valkey(connectionString)
  const subscriber = new Valkey(connectionString)
  const pendingReplies = new Map()
  const activeHeartbeats = new Set()
  const pendingKey = 'application-commands:pending'
  const wakeupChannel = 'application-commands:wakeup'
  let handler
  let closing = false
  let polling = false
  let pollOffset = 0

  function requestKey (requestId) {
    return `application-commands:requests:${requestId}`
  }

  function claimKey (requestId) {
    return `application-commands:claims:${requestId}`
  }

  function completionKey (requestId) {
    return `application-commands:completions:${requestId}`
  }

  function replyChannel (requestId) {
    return `application-commands:replies:${requestId}`
  }

  function logError (err) {
    if (!closing) {
      fastify.log.error({ err }, 'Application command Valkey error')
    }
  }

  client.on('error', logError)
  subscriber.on('error', logError)

  function serializeError (err) {
    return {
      name: err.name,
      message: err.message,
      code: err.code,
      statusCode: err.statusCode
    }
  }

  function deserializeError (data) {
    const err = new Error(data.message)
    err.name = data.name ?? err.name
    err.code = data.code
    err.statusCode = data.statusCode
    return err
  }

  function settleReply (pending, completion) {
    if (completion.success) {
      pending.finish(null, completion.result)
    } else {
      pending.finish(deserializeError(completion.error))
    }
  }

  async function publishCompletion (requestId, completion) {
    await client.publish(replyChannel(requestId), JSON.stringify(completion))
  }

  async function completeCommand (requestId, token, completion) {
    const completed = await client.eval(
      COMPLETE_COMMAND_SCRIPT,
      4,
      claimKey(requestId),
      completionKey(requestId),
      pendingKey,
      requestKey(requestId),
      token,
      JSON.stringify(completion),
      commandTtl,
      requestId
    )
    if (completed === 1) {
      await publishCompletion(requestId, completion)
    }
  }

  async function executeClaimedCommand (message, token) {
    const heartbeat = setInterval(() => {
      if (closing || Date.now() >= message.expiresAt) {
        clearInterval(heartbeat)
        activeHeartbeats.delete(heartbeat)
        return
      }
      client.eval(RENEW_CLAIM_SCRIPT, 1, claimKey(message.requestId), token, leaseDuration).catch(logError)
    }, Math.max(50, Math.floor(leaseDuration / 3)))
    activeHeartbeats.add(heartbeat)

    try {
      let completion
      try {
        const result = await handler.execute(message)
        completion = { success: true, result }
      } catch (err) {
        completion = { success: false, error: serializeError(err) }
      }

      if (!closing && Date.now() < message.expiresAt) {
        await completeCommand(message.requestId, token, completion)
      }
    } finally {
      clearInterval(heartbeat)
      activeHeartbeats.delete(heartbeat)
    }
  }

  async function processCommand (requestId) {
    if (closing || await client.exists(completionKey(requestId))) {
      return
    }

    const payload = await client.get(requestKey(requestId))
    if (!payload) {
      await client.zrem(pendingKey, requestId)
      return
    }

    const message = JSON.parse(payload)
    if (Date.now() >= message.expiresAt) {
      await client.zrem(pendingKey, requestId)
      await client.del(requestKey(requestId), claimKey(requestId))
      return
    }

    if (!handler || !await handler.canHandle(message) || Date.now() >= message.expiresAt) {
      return
    }

    const token = `${instanceId}:${randomUUID()}`
    const remainingTtl = message.expiresAt - Date.now()
    if (remainingTtl <= 0) {
      return
    }
    const leaseTtl = Math.min(leaseDuration, remainingTtl)
    const claimed = await client.set(claimKey(requestId), token, 'PX', leaseTtl, 'NX')
    if (claimed !== 'OK') {
      return
    }

    if (Date.now() >= message.expiresAt || await client.exists(completionKey(requestId))) {
      await client.eval(RELEASE_CLAIM_SCRIPT, 1, claimKey(requestId), token)
      return
    }

    executeClaimedCommand(message, token).catch(err => {
      fastify.log.error({ err, applicationId: message.applicationId }, 'Unhandled application command error')
    })
  }

  async function pollPendingCommands () {
    if (closing || polling) {
      return
    }

    polling = true
    try {
      const now = Date.now()
      const expired = await client.zrangebyscore(pendingKey, '-inf', now)
      if (expired.length > 0) {
        const cleanup = client.multi().zrem(pendingKey, ...expired)
        for (const requestId of expired) {
          cleanup.del(requestKey(requestId), claimKey(requestId))
        }
        await cleanup.exec()
      }

      const total = await client.zcount(pendingKey, `(${now}`, '+inf')
      if (pollOffset >= total) {
        pollOffset = 0
      }
      const pending = await client.zrangebyscore(pendingKey, `(${now}`, '+inf', 'LIMIT', pollOffset, 100)
      pollOffset = total > 0 ? (pollOffset + pending.length) % total : 0
      for (const requestId of pending) {
        processCommand(requestId).catch(logError)
      }
    } finally {
      polling = false
    }
  }

  subscriber.on('message', (channel, payload) => {
    if (channel === wakeupChannel) {
      processCommand(payload).catch(logError)
      return
    }

    const pending = pendingReplies.get(channel)
    if (!pending) {
      return
    }

    try {
      settleReply(pending, JSON.parse(payload))
    } catch (err) {
      pending.finish(err)
    }
  })

  await subscriber.subscribe(wakeupChannel)
  const pollTimer = setInterval(() => pollPendingCommands().catch(logError), pollInterval)

  fastify.decorate('registerApplicationCommandHandler', commandHandler => {
    if (handler) {
      throw new Error('Application command handler is already registered')
    }
    if (typeof commandHandler?.canHandle !== 'function' || typeof commandHandler?.execute !== 'function') {
      throw new TypeError('Application command handler must implement canHandle and execute')
    }
    handler = commandHandler
  })

  // A command targets either any pod of an application ({ applicationId }) or
  // one specific pod ({ machineId }): the target keys are carried verbatim in
  // the coordination message, and the registered handler matches on them.
  async function executeDistributedCommand (target, command, params, metadata) {
    const requestId = randomUUID()
    const responseChannel = replyChannel(requestId)
    const expiresAt = Date.now() + commandTtl
    const message = { requestId, expiresAt, ...target, command, params, metadata }

    await client.multi()
      .set(requestKey(requestId), JSON.stringify(message), 'PX', commandTtl)
      .zadd(pendingKey, expiresAt, requestId)
      .exec()

    return new Promise((resolve, reject) => {
      const pending = {
        settled: false,
        timeout: null,
        completionPoll: null,
        finish (err, result) {
          if (pending.settled) {
            return
          }

          pending.settled = true
          clearTimeout(pending.timeout)
          clearInterval(pending.completionPoll)
          pendingReplies.delete(responseChannel)
          subscriber.unsubscribe(responseChannel).catch(logError)
          if (err) {
            reject(err)
          } else {
            resolve(result)
          }
        }
      }

      pendingReplies.set(responseChannel, pending)
      pending.timeout = setTimeout(() => {
        pending.finish(target.machineId
          ? new NoActiveMachineConnectionError(target.machineId)
          : new NoActiveApplicationConnectionError(target.applicationId))
      }, commandTimeout)
      pending.completionPoll = setInterval(async () => {
        try {
          const value = await client.get(completionKey(requestId))
          if (value) {
            settleReply(pending, JSON.parse(value))
          }
        } catch (err) {
          logError(err)
        }
      }, pollInterval)

      subscriber.subscribe(responseChannel).catch(logError)
      client.publish(wakeupChannel, requestId).catch(logError)
    })
  }

  fastify.decorate(
    'executeDistributedApplicationCommand',
    (applicationId, command, params = {}, metadata = {}) => {
      return executeDistributedCommand({ applicationId }, command, params, metadata)
    }
  )

  fastify.decorate(
    'executeDistributedMachineCommand',
    (machineId, command, params = {}, metadata = {}) => {
      return executeDistributedCommand({ machineId }, command, params, metadata)
    }
  )

  fastify.addHook('onClose', async () => {
    closing = true
    clearInterval(pollTimer)
    for (const heartbeat of activeHeartbeats) {
      clearInterval(heartbeat)
    }
    activeHeartbeats.clear()
    for (const pending of pendingReplies.values()) {
      pending.finish(new Error('Application command coordination is closing'))
    }
    subscriber.disconnect()
    client.disconnect()
  })
}, {
  name: 'application-command-coordination',
  dependencies: ['config']
})
