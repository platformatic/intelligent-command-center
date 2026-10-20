'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { startCacheManager } = require('./helper')

// Records the clients subscribing to the keyspace notifications
function recordSubscribers (t) {
  const subscribers = []

  const subscribe = Redis.prototype.subscribe
  Redis.prototype.subscribe = function (...channels) {
    if (channels.includes('__keyevent@0__:set')) {
      subscribers.push(this)
    }
    return subscribe.apply(this, channels)
  }
  t.after(() => { Redis.prototype.subscribe = subscribe })

  return subscribers
}

function page () {
  return Buffer.from(pack({
    applicationId: 'frontend',
    lastModified: Date.now(),
    revalidate: 60,
    value: { kind: 'APP_PAGE', headers: {}, html: '' }
  })).toString('base64url')
}

function pageKey (keyPrefix, route) {
  return `${keyPrefix}:cache:next:frontend:values:${Buffer.from(route).toString('base64url')}`
}

async function listRoutes (cacheManager, applicationId) {
  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)
  return JSON.parse(body).server.map((entry) => entry.route).sort()
}

test('should list the changes made while the notifications were disconnected', async (t) => {
  const subscribers = recordSubscribers(t)

  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)
  const keyPrefix = `${applicationId}:`

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  await redis.set(pageKey(keyPrefix, '/deleted'), page(), 'EX', 60)
  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), ['/deleted'])

  // The notifications sent while the subscribers reconnect are lost
  assert.ok(subscribers.length > 0)
  const reconnected = subscribers.map((subscriber) => once(subscriber, 'ready'))
  for (const subscriber of subscribers) {
    subscriber.stream.destroy()
  }

  await redis.del(pageKey(keyPrefix, '/deleted'))
  await redis.set(pageKey(keyPrefix, '/created'), page(), 'EX', 60)

  await Promise.all(reconnected)
  await sleep(200)

  assert.deepStrictEqual(await listRoutes(cacheManager, applicationId), ['/created'])
})
