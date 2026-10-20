'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { request } = require('undici')
const { startCacheManager, startNextCacheApp } = require('./helper')

// The deletion time of the Next.js entries is their TTL in Valkey, which depends on the
// @platformatic/next version and can be extended after the entry is stored
const ttl = 5000

async function getNextEntries (cacheManager, applicationId) {
  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  const { client, server } = JSON.parse(body)
  return [...client, ...server].filter(entry => entry.kind.startsWith('NEXT_CACHE_'))
}

async function setValuesTTL (keyPrefix) {
  const redis = new Redis('redis://127.0.0.1:6342')

  try {
    const keys = []
    for await (const batch of redis.scanStream({ match: `${keyPrefix}:cache:next:*:values:*` })) {
      keys.push(...batch)
    }

    assert.ok(keys.length > 0)
    for (const key of keys) {
      await redis.expire(key, ttl)
    }

    return Date.now() + ttl * 1000
  } finally {
    await redis.quit()
  }
}

function assertDeleteAt (entries, deleteAt) {
  assert.ok(entries.length > 0)

  for (const entry of entries) {
    assert.ok(Math.abs(entry.deleteAt - deleteAt) < 5000, `${entry.kind}: ${entry.deleteAt} != ${deleteAt}`)
  }
}

test('should show when Valkey deletes the nextjs entries', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  const deleteAt = await setValuesTTL(keyPrefix)

  assertDeleteAt(await getNextEntries(cacheManager, applicationId), deleteAt)
})

test('should update the deletion time when the TTL of a nextjs entry changes', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  // Load the entries before changing their TTL
  assert.ok((await getNextEntries(cacheManager, applicationId)).length > 0)

  const deleteAt = await setValuesTTL(keyPrefix)

  // The listing is updated asynchronously, from the Valkey keyspace notifications
  let entries = await getNextEntries(cacheManager, applicationId)
  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    if (entries.every(entry => Math.abs(entry.deleteAt - deleteAt) < 5000)) {
      break
    }

    await sleep(100)
    entries = await getNextEntries(cacheManager, applicationId)
  }

  assertDeleteAt(entries, deleteAt)
})
