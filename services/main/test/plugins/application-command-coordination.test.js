'use strict'

const assert = require('node:assert')
const { randomUUID } = require('node:crypto')
const { test } = require('node:test')
const { setTimeout: sleep } = require('node:timers/promises')
const Fastify = require('fastify')
const fp = require('fastify-plugin')
const Valkey = require('iovalkey')
const applicationCommandCoordination = require('../../lib/plugins/application-command-coordination')

async function buildCoordinator (t, overrides = {}) {
  const configPlugin = fp(async function (app) {
    app.decorate('config', {
      PLT_ICC_VALKEY_CONNECTION_STRING: 'redis://localhost:6343',
      PLT_APPLICATION_COMMAND_TIMEOUT: 1000,
      PLT_APPLICATION_COMMAND_TTL: 2000,
      ...overrides
    })
  }, { name: 'config' })
  const app = Fastify({ logger: { level: 'silent' } })
  await app.register(configPlugin)
  await app.register(applicationCommandCoordination)
  await app.ready()
  t.after(() => app.close())
  return app
}

async function waitFor (predicate, timeout = 1000) {
  const deadline = Date.now() + timeout
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting for condition')
    await sleep(20)
  }
}

test('coordinates an application command across instances', async t => {
  const applicationId = randomUUID()
  const origin = await buildCoordinator(t)
  const remote1 = await buildCoordinator(t)
  const remote2 = await buildCoordinator(t)
  const executions = []

  remote1.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId,
    execute: async message => {
      executions.push({ instance: 'remote-1', command: message.command, params: message.params })
      return { instance: 'remote-1', handled: true }
    }
  })
  remote2.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId,
    execute: async message => {
      executions.push({ instance: 'remote-2', command: message.command, params: message.params })
      return { instance: 'remote-2', handled: true }
    }
  })

  const result = await origin.executeDistributedApplicationCommand(
    applicationId,
    'refresh-application-state',
    { force: true }
  )

  assert.strictEqual(executions.length, 1)
  assert.deepStrictEqual(executions[0], {
    instance: result.instance,
    command: 'refresh-application-state',
    params: { force: true }
  })
  assert.strictEqual(result.handled, true)
})

test('records a command failure without retrying another instance', async t => {
  const applicationId = randomUUID()
  const origin = await buildCoordinator(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 500, PLT_APPLICATION_COMMAND_TTL: 800 })
  const first = await buildCoordinator(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 500, PLT_APPLICATION_COMMAND_TTL: 800 })
  const second = await buildCoordinator(t, { PLT_APPLICATION_COMMAND_TIMEOUT: 500, PLT_APPLICATION_COMMAND_TTL: 800 })
  let failed = false
  let secondExecutions = 0

  first.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId && !failed,
    execute: async () => {
      failed = true
      throw new Error('command failed')
    }
  })
  second.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId && failed,
    execute: async () => {
      secondExecutions++
      return { handled: true }
    }
  })

  await assert.rejects(
    origin.executeDistributedApplicationCommand(applicationId, 'refresh-application-state'),
    /command failed/
  )
  await sleep(300)

  assert.strictEqual(secondExecutions, 0)
})

test('fails over when the lease owner disappears without recording a result', async t => {
  const applicationId = randomUUID()
  const options = { PLT_APPLICATION_COMMAND_TIMEOUT: 1000, PLT_APPLICATION_COMMAND_TTL: 800 }
  const origin = await buildCoordinator(t, options)
  const first = await buildCoordinator(t, options)
  const second = await buildCoordinator(t, options)
  const started = Promise.withResolvers()
  let secondEnabled = false

  first.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId,
    execute: async () => {
      started.resolve()
      return new Promise(() => {})
    }
  })
  second.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId && secondEnabled,
    execute: async () => ({ instance: 'second', handled: true })
  })

  const resultPromise = origin.executeDistributedApplicationCommand(applicationId, 'refresh-application-state')
  await started.promise
  secondEnabled = true
  await first.close()

  const result = await resultPromise
  assert.deepStrictEqual(result, { instance: 'second', handled: true })
})

test('continues delivery after the originating instance disappears', async t => {
  const applicationId = randomUUID()
  const options = { PLT_APPLICATION_COMMAND_TIMEOUT: 1000, PLT_APPLICATION_COMMAND_TTL: 800 }
  const origin = await buildCoordinator(t, options)
  const remote = await buildCoordinator(t, options)
  const redis = new Valkey('redis://localhost:6343')
  const executed = Promise.withResolvers()
  let enabled = false
  t.after(() => redis.quit())

  remote.registerApplicationCommandHandler({
    canHandle: message => message.applicationId === applicationId && enabled,
    execute: async () => {
      executed.resolve()
      return { handled: true }
    }
  })

  const initialPending = await redis.zcard('application-commands:pending')
  const request = origin.executeDistributedApplicationCommand(applicationId, 'refresh-application-state')
  request.catch(() => {})
  await waitFor(async () => await redis.zcard('application-commands:pending') > initialPending)

  await origin.close()
  enabled = true

  await Promise.race([
    executed.promise,
    sleep(1000).then(() => assert.fail('Persisted command was not executed'))
  ])
})
