'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { Redis } = require('iovalkey')
const { NextCacheManager } = require('../lib/next-cache-manager')

const logger = { error () {}, warn () {}, info () {}, debug () {} }

test('should subscribe again after a failed subscription', async (t) => {
  // A user that cannot configure the keyspace notifications, so that subscribing fails.
  // The ACL of the test Valkey allows creating users but not deleting them, so it is reset on each run.
  const username = 'cache-manager-no-config'
  const password = randomUUID()

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())
  await redis.call('ACL', 'SETUSER', username, 'reset', 'on', `>${password}`, '~*', '&*', '+@all', '-config')

  const manager = new NextCacheManager({
    configureKeyspaceEvents: true,
    logger,
    clientOpts: { host: '127.0.0.1', port: 6342, username, password }
  })

  await assert.rejects(manager.subscribe(), /NOPERM/)
  await assert.rejects(manager.subscribe(), /NOPERM/)

  await manager.close()
})
