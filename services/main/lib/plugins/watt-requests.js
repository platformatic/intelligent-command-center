'use strict'

const { randomUUID } = require('node:crypto')
const fp = require('fastify-plugin')
const { NoActiveApplicationConnectionError } = require('../errors')
const { validate } = require('../watt-websocket-schemas')
const { APPLICATION_COMMAND_CAPABILITY, isDurableObjectsCommand, isLegacyCommand, toApplicationCommand, fromApplicationAnswer, fromLegacyAnswer } = require('../durable-objects-commands')

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = fp(async function (fastify) {
  const machineConnections = new Map()
  const applicationMachines = new Map()
  const machineApplications = new Map()
  // What the watt-extra of each connected pod told it can do, when it connected: a Set, see registerClientHandler()
  const machineCapabilities = new Map()
  const supportedCommands = new Set([
    'trigger-flamegraph',
    'trigger-heapprofile',
    'start-profiling',
    'stop-profiling',
    'run-scheduled-job',
    'durable-objects-promote',
    'durable-objects-drain',
    'durable-objects-list',
    'durable-objects-resume',
    'durable-objects-index',
    'durable-objects-members',
    'durable-objects-classes',
    'durable-objects-diagnose'
  ])
  // Commands whose frame carries a requestId, because the pod answers with the
  // result of the execution once it is done. Sending a requestId for anything
  // else would register a correlation which is never settled.
  const resultCommands = new Set(['run-scheduled-job', 'durable-objects-promote', 'durable-objects-drain', 'durable-objects-list', 'durable-objects-resume', 'durable-objects-index', 'durable-objects-members', 'durable-objects-classes', 'durable-objects-diagnose'])
  // Commands whose caller waits for the pod's answer: the dispatch resolves with
  // it, within the command timeout, instead of reporting it out of band as the
  // scheduler does. The pod answers these quickly: a drain is started and its
  // progress reported, not awaited.
  const awaitedCommands = new Set(['durable-objects-promote', 'durable-objects-drain', 'durable-objects-list', 'durable-objects-resume', 'durable-objects-index', 'durable-objects-members', 'durable-objects-classes', 'durable-objects-diagnose'])
  const resultTimeout = fastify.config.PLT_APPLICATION_COMMAND_RESULT_TIMEOUT
  const awaitedResultTimeout = fastify.config.PLT_APPLICATION_COMMAND_TIMEOUT
  // requestId -> the dispatch awaiting the pod's execution result
  const pendingResults = new Map()

  fastify.decorate('machineConnections', machineConnections)
  fastify.decorate('applicationMachines', applicationMachines)
  fastify.decorate('isCurrentMachineConnection', (machineId, connection) => {
    return machineConnections.get(machineId) === connection
  })

  function isConnectionOpen (connection) {
    return connection && (connection.readyState === undefined || connection.readyState === 1)
  }

  function trackPendingResult (requestId, machineId, connection, metadata, waiter = null) {
    const timeout = waiter ? awaitedResultTimeout : resultTimeout
    const pending = { machineId, connection, metadata, waiter }
    pending.timer = setTimeout(() => {
      settlePendingResult(requestId, {
        success: false,
        error: {
          name: 'Error',
          message: `Machine ${machineId} did not report the result of the command within ${timeout}ms`
        }
      })
    }, timeout)
    pending.timer.unref?.()
    pendingResults.set(requestId, pending)
  }

  // Drops a correlation without reporting anything: used when the dispatch
  // itself failed, in which case the caller already sees the error.
  function discardPendingResult (requestId) {
    const pending = pendingResults.get(requestId)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    pendingResults.delete(requestId)
  }

  function settlePendingResult (requestId, execution) {
    const pending = pendingResults.get(requestId)
    if (!pending) {
      return false
    }

    clearTimeout(pending.timer)
    pendingResults.delete(requestId)

    // An awaited command hands the answer to its caller; the others are
    // reconciled with the scheduler run they belong to
    if (pending.waiter) {
      pending.waiter(execution)
      return true
    }

    fastify.reportJobExecutionResult(pending.metadata, execution).catch(err => {
      fastify.log.error({ err, requestId }, 'Failed to report a command execution result')
    })

    return true
  }

  // A closed socket can no longer deliver the result of the commands it
  // accepted: they are recorded as failures so the job is retried instead of
  // being silently counted as successful.
  function failPendingResults (connection, message) {
    for (const [requestId, pending] of pendingResults) {
      if (pending.connection === connection) {
        settlePendingResult(requestId, {
          success: false,
          error: { name: 'Error', message }
        })
      }
    }
  }

  function removeMachineConnection (machineId, connection) {
    if (connection && machineConnections.get(machineId) !== connection) {
      return
    }

    machineConnections.delete(machineId)
    machineCapabilities.delete(machineId)

    const applicationId = machineApplications.get(machineId)
    machineApplications.delete(machineId)
    if (!applicationId) {
      return
    }

    const machineIds = applicationMachines.get(applicationId)
    machineIds?.delete(machineId)
    if (machineIds?.size === 0) {
      applicationMachines.delete(applicationId)
    }
  }

  fastify.decorate('executeMachineCommand', async (machineId, command, params = {}, options = {}) => {
    if (!supportedCommands.has(command)) {
      throw new Error(`Unknown command: ${command}`)
    }

    const connection = machineConnections.get(machineId)
    if (!isConnectionOpen(connection)) {
      removeMachineConnection(machineId, connection)
      throw new Error(`No active connection for machine ${machineId}`)
    }

    // The Durable Objects commands reach the pod as the command of watt-extra for its applications, when its
    // watt-extra told that it has it, see durable-objects-commands.js. An older watt-extra has the commands itself,
    // those of its time: they are sent to it as they are, and it makes their answer.
    const translated = isDurableObjectsCommand(command) && machineCapabilities.get(machineId)?.has(APPLICATION_COMMAND_CAPABILITY) === true

    if (isDurableObjectsCommand(command) && !translated && !isLegacyCommand(command)) {
      throw new Error(`The watt-extra of the machine ${machineId} does not support the ${command} command`)
    }

    const requestId = resultCommands.has(command) ? randomUUID() : null

    async function sendCommand (command) {
      const frame = translated ? toApplicationCommand(command, params) : { command, params }
      const payload = requestId ? { requestId, ...frame } : frame
      const message = JSON.stringify(payload)
      await new Promise((resolve, reject) => {
        let settled = false
        const finish = err => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          if (err) {
            reject(err)
          } else {
            resolve()
          }
        }
        const timer = setTimeout(() => {
          finish(new Error(`Timed out sending command to machine ${machineId}`))
        }, Math.max(50, Math.floor(fastify.config.PLT_APPLICATION_COMMAND_TIMEOUT / 2)))

        try {
          const result = connection.send(message, finish)
          if (connection.send.length < 2) {
            if (result?.then) {
              result.then(() => finish(), finish)
            } else {
              finish()
            }
          }
        } catch (err) {
          finish(err)
        }
      })
    }

    let answer = null

    if (requestId) {
      // Registered before the write so a reply arriving immediately still
      // finds its correlation.
      let waiter = null

      if (awaitedCommands.has(command)) {
        answer = new Promise(resolve => {
          waiter = resolve
        })
      }

      trackPendingResult(requestId, machineId, connection, options.metadata, waiter)
    }

    try {
      await sendCommand(command)
    } catch (err) {
      discardPendingResult(requestId)
      throw err
    }

    if (answer) {
      // { success, result } or { success: false, error }, as the pod answered: for the Durable Objects commands, one
      // answer is made of those of the applications of the pod
      const answered = await answer
      const { success, result, error } = translated ? fromApplicationAnswer(command, answered) : isDurableObjectsCommand(command) ? fromLegacyAnswer(command, answered) : answered
      return { triggered: true, requestId, success, ...(result === undefined ? {} : { result }), ...(error === undefined ? {} : { error }) }
    }

    return requestId ? { triggered: true, requestId } : { triggered: true }
  })

  // Correlates a message coming from a pod with the command it answers. Frames
  // without a requestId belong to the updates protocol and are ignored here.
  fastify.decorate('handleMachineCommandReply', (machineId, data) => {
    let payload
    try {
      payload = JSON.parse(data.toString())
    } catch {
      return false
    }

    if (!payload || typeof payload.requestId !== 'string') {
      return false
    }

    const validationError = validate('result', payload)
    if (validationError) {
      fastify.log.warn(
        { machineId, requestId: payload.requestId, validationError },
        'Received an invalid command result frame'
      )
      return false
    }

    const pending = pendingResults.get(payload.requestId)
    if (!pending || pending.machineId !== machineId) {
      fastify.log.warn(
        { machineId, requestId: payload.requestId },
        'Received a command result for an unknown request'
      )
      return false
    }

    return settlePendingResult(payload.requestId, {
      success: payload.success,
      result: payload.result,
      error: payload.error
    })
  })

  function hasLocalApplicationConnection (applicationId, command) {
    if (!supportedCommands.has(command)) {
      return false
    }

    const machineIds = applicationMachines.get(applicationId)
    return [...(machineIds ?? [])].some(machineId => {
      return isConnectionOpen(machineConnections.get(machineId))
    })
  }

  async function executeLocalApplicationCommand (applicationId, command, params, metadata) {
    const machineIds = applicationMachines.get(applicationId)
    if (!machineIds) {
      return null
    }

    for (const machineId of [...machineIds]) {
      const connection = machineConnections.get(machineId)
      if (!isConnectionOpen(connection)) {
        removeMachineConnection(machineId, connection)
        continue
      }

      machineIds.delete(machineId)
      machineIds.add(machineId)

      try {
        const result = await fastify.executeMachineCommand(machineId, command, params, { metadata })
        return { machineId, ...result }
      } catch (err) {
        removeMachineConnection(machineId, connection)
        throw err
      }
    }

    return null
  }

  fastify.registerApplicationCommandHandler({
    canHandle ({ applicationId, machineId, command }) {
      if (!supportedCommands.has(command)) {
        return false
      }

      // A machine-targeted command is only claimed by the replica holding
      // that machine's connection: it must not fall back to another pod.
      if (machineId) {
        return isConnectionOpen(machineConnections.get(machineId))
      }

      return hasLocalApplicationConnection(applicationId, command)
    },
    async execute ({ applicationId, machineId, command, params, metadata }) {
      if (machineId) {
        const result = await fastify.executeMachineCommand(machineId, command, params, { metadata })
        return { machineId, ...result }
      }

      const result = await executeLocalApplicationCommand(applicationId, command, params, metadata)
      if (!result) {
        throw new NoActiveApplicationConnectionError(applicationId)
      }
      return result
    }
  })

  // Dispatches a command to one specific pod, on whichever ICC replica holds
  // its connection: directly when it is local, through the distributed
  // coordination otherwise.
  fastify.decorate('executePodCommand', async (machineId, command, params = {}) => {
    if (!supportedCommands.has(command)) {
      throw new Error(`Unknown command: ${command}`)
    }

    if (isConnectionOpen(machineConnections.get(machineId))) {
      return fastify.executeMachineCommand(machineId, command, params)
    }

    return fastify.executeDistributedMachineCommand(machineId, command, params)
  })

  fastify.decorate('executeApplicationCommand', async (applicationId, command, params = {}, metadata = {}) => {
    if (!supportedCommands.has(command)) {
      throw new Error(`Unknown command: ${command}`)
    }

    return fastify.executeDistributedApplicationCommand(applicationId, command, params, metadata)
  })

  // capabilities are what the watt-extra of the pod told it can do, in the query of the URL it connected to
  fastify.decorate('registerClientHandler', (connection, machineId, applicationId, { capabilities = [] } = {}) => {
    connection.on('close', () => {
      failPendingResults(
        connection,
        `Machine ${machineId} disconnected before reporting the result of the command`
      )
      if (machineId) {
        removeMachineConnection(machineId, connection)
      }
    })

    if (machineId) {
      connection.on('message', data => {
        fastify.handleMachineCommandReply(machineId, data)
      })
    }

    if (machineId) {
      removeMachineConnection(machineId)
      machineConnections.set(machineId, connection)
      machineCapabilities.set(machineId, new Set(capabilities))

      if (applicationId) {
        machineApplications.set(machineId, applicationId)
        let machineIds = applicationMachines.get(applicationId)
        if (!machineIds) {
          machineIds = new Set()
          applicationMachines.set(applicationId, machineIds)
        }
        machineIds.add(machineId)
      }
    }
  })
  fastify.addHook('onClose', async () => {
    for (const pending of pendingResults.values()) {
      clearTimeout(pending.timer)
      // A caller waiting for the answer is not left hanging
      pending.waiter?.({ success: false, error: { name: 'Error', message: 'The service is closing' } })
    }
    pendingResults.clear()
  })
}, {
  name: 'watt-requests',
  dependencies: ['config', 'application-command-coordination', 'job-results']
})
