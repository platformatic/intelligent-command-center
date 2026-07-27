'use strict'

const fp = require('fastify-plugin')
const { NoActiveApplicationConnectionError } = require('../errors')

/** @param {import('fastify').FastifyInstance} fastify */
module.exports = fp(async function (fastify) {
  const machineConnections = new Map()
  const applicationMachines = new Map()
  const machineApplications = new Map()
  const supportedCommands = new Set(['trigger-flamegraph', 'trigger-heapprofile', 'run-scheduled-job'])

  fastify.decorate('machineConnections', machineConnections)
  fastify.decorate('applicationMachines', applicationMachines)
  fastify.decorate('isCurrentMachineConnection', (machineId, connection) => {
    return machineConnections.get(machineId) === connection
  })

  function isConnectionOpen (connection) {
    return connection && (connection.readyState === undefined || connection.readyState === 1)
  }

  function removeMachineConnection (machineId, connection) {
    if (connection && machineConnections.get(machineId) !== connection) {
      return
    }

    machineConnections.delete(machineId)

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

  fastify.decorate('executeMachineCommand', async (machineId, command, params = {}) => {
    if (!supportedCommands.has(command)) {
      throw new Error(`Unknown command: ${command}`)
    }

    const connection = machineConnections.get(machineId)
    if (!isConnectionOpen(connection)) {
      removeMachineConnection(machineId, connection)
      throw new Error(`No active connection for machine ${machineId}`)
    }

    async function sendCommand (command) {
      const message = JSON.stringify({ command, params })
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

    await sendCommand(command)
    return { triggered: true }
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

  async function executeLocalApplicationCommand (applicationId, command, params) {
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
        const result = await fastify.executeMachineCommand(machineId, command, params)
        return { machineId, ...result }
      } catch (err) {
        removeMachineConnection(machineId, connection)
        throw err
      }
    }

    return null
  }

  fastify.registerApplicationCommandHandler({
    canHandle ({ applicationId, command }) {
      return hasLocalApplicationConnection(applicationId, command)
    },
    async execute ({ applicationId, command, params }) {
      const result = await executeLocalApplicationCommand(applicationId, command, params)
      if (!result) {
        throw new NoActiveApplicationConnectionError(applicationId)
      }
      return result
    }
  })

  fastify.decorate('executeApplicationCommand', async (applicationId, command, params = {}) => {
    if (!supportedCommands.has(command)) {
      throw new Error(`Unknown command: ${command}`)
    }

    return fastify.executeDistributedApplicationCommand(applicationId, command, params)
  })

  fastify.decorate('registerClientHandler', (connection, machineId, applicationId) => {
    connection.on('close', () => {
      if (machineId) {
        removeMachineConnection(machineId, connection)
      }
    })

    if (machineId) {
      removeMachineConnection(machineId)
      machineConnections.set(machineId, connection)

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
}, {
  name: 'watt-requests',
  dependencies: ['config', 'application-command-coordination']
})
