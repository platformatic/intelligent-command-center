'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { Redis } = require('iovalkey')
const { pack } = require('msgpackr')
const { request } = require('undici')
const { startCacheManager, startNextCacheApp } = require('./helper')

const fixture = 'next-cache-components'

async function getComponentEntries (cacheManager, applicationId) {
  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache`
  })
  assert.strictEqual(statusCode, 200, body)

  const { server } = JSON.parse(body)
  return server.filter((entry) => entry.kind === 'NEXT_CACHE_COMPONENT')
}

async function getComponentEntry (cacheManager, applicationId) {
  return (await getComponentEntries(cacheManager, applicationId))[0]
}

// Readable form of an entry ID: the Valkey key section with the Next.js key decoded
function describeEntry (id) {
  const key = Buffer.from(id, 'base64url').toString()
  return key.replace(/[^:]+$/, encoded => Buffer.from(encoded, 'base64url').toString())
}

test('should get the nextjs "use cache" entries', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix, fixture)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  const entry = await getComponentEntry(cacheManager, applicationId)
  assert.ok(entry)
  assert.strictEqual(entry.serviceId, 'frontend')
  assert.strictEqual(entry.args, '["shoes"]')
  assert.deepStrictEqual(entry.tags, ['products'])
  assert.strictEqual(typeof entry.id, 'string')
  assert.strictEqual(typeof entry.cachedAt, 'number')
  // The deletion time comes from the TTL in Valkey (the expire), read some milliseconds after the entry was stored
  assert.ok(Math.abs(entry.deleteAt - entry.cachedAt - 300_000) < 1000, `${entry.deleteAt - entry.cachedAt}`)

  // Only recorded by @platformatic/next versions that read the server references manifest
  if (entry.file !== undefined) {
    assert.strictEqual(entry.file, 'src/lib/products.js')
  }

  const { statusCode, body } = await cacheManager.inject({
    url: `/applications/${applicationId}/http-cache/${entry.id}?kind=NEXT_CACHE_COMPONENT`
  })
  assert.strictEqual(statusCode, 200, body)
  assert.match(body, /"category":"shoes"/)
})

test('should get the "use cache" arguments whatever Next.js appends to the key', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const functionId = 'c0'.repeat(21)
  // Brackets and quotes inside of the arguments must not be taken for the end of the list
  const args = [']] "shoes" [', { sizes: [42] }]
  const key = JSON.stringify([functionId, args, ['build-id']])
  const suffixes = {
    none: '',
    // Next.js >= 16.5 appends the hash of the environment variables the function reads
    envHash: '7b'.repeat(32),
    rootParams: '[["lang","en"]]',
    both: '7b'.repeat(32) + '[["lang","en"]]'
  }

  const value = pack({ tags: [], timestamp: Date.now(), revalidate: 120, expire: 300 })
  for (const [name, suffix] of Object.entries(suffixes)) {
    const encodedKey = Buffer.from(key + suffix).toString('base64url')
    await redis.set(
      `${applicationId}::cache:next:${name}:components:values:${encodedKey}`,
      value.toString('base64url')
    )
  }

  const entries = await getComponentEntries(cacheManager, applicationId)
  const argsByName = Object.fromEntries(
    entries.map(({ id, args }) => [describeEntry(id).split(':')[0], args])
  )

  const expectedArgs = JSON.stringify(args)
  assert.deepStrictEqual(argsByName, {
    none: expectedArgs,
    envHash: expectedArgs,
    rootParams: expectedArgs,
    both: expectedArgs
  })
})

test('should invalidate the nextjs "use cache" entries', async (t) => {
  const applicationId = randomUUID()
  const cacheManager = await startCacheManager(t)

  const keyPrefix = `${applicationId}:`
  const nextApp = await startNextCacheApp(t, keyPrefix, fixture)

  {
    const { statusCode } = await request(nextApp.url)
    assert.strictEqual(statusCode, 200)
  }

  // @platformatic/next versions before the build ID fix can also store a copy of the entry
  // during the build, under the "development" subprefix: invalidate all of them
  const entries = await getComponentEntries(cacheManager, applicationId)
  assert.ok(entries.length > 0)

  const redis = new Redis('redis://127.0.0.1:6342')
  t.after(() => redis.quit())

  const tagsKeySuffix = `:tags:${Buffer.from('products').toString('base64url')}`
  const keys = entries.map(({ id }) => {
    const key = `${keyPrefix}:cache:next:${Buffer.from(id, 'base64url').toString()}`
    return { key, tagsKey: key.replace(/:values:[^:]+$/, tagsKeySuffix) }
  })

  for (const { key, tagsKey } of keys) {
    assert.strictEqual(await redis.sismember(tagsKey, key), 1)
  }

  {
    const { statusCode, body } = await cacheManager.inject({
      method: 'POST',
      url: `/applications/${applicationId}/http-cache/invalidate`,
      body: { nextCacheIds: entries.map(({ id }) => id) }
    })
    assert.strictEqual(statusCode, 200, body)
  }

  for (const { key, tagsKey } of keys) {
    assert.strictEqual(await redis.exists(key), 0)
    assert.strictEqual(await redis.sismember(tagsKey, key), 0)
  }

  // The listing is updated asynchronously, from the Valkey keyspace notifications
  let listed = await getComponentEntries(cacheManager, applicationId)
  for (const deadline = Date.now() + 10_000; listed.length && Date.now() < deadline;) {
    await sleep(100)
    listed = await getComponentEntries(cacheManager, applicationId)
  }

  assert.deepStrictEqual(listed.map(({ id }) => describeEntry(id)), [])
})
