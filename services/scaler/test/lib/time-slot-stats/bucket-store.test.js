'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const Store = require('../../../lib/store')
const { BUCKET_PREFIX } = require('../../../lib/store-constants')
const { valkeyConnectionString } = require('../../helper')

function mockLog () {
  return { error () {}, warn () {}, info () {}, debug () {} }
}

test('bucket open / append / read / clear round-trip', async (t) => {
  const store = new Store(valkeyConnectionString, mockLog())
  t.after(() => store.close())
  const appId = randomUUID()

  assert.equal(await store.getTimeSlotBucket(appId), null)

  await store.createTimeSlotBucket({
    applicationId: appId,
    slotStart: 1000,
    isFirstTimeSlot: true,
    initialPodCounts: null,
    ttlSeconds: 60
  })
  await store.appendTimeSlotBucket({ applicationId: appId, timestamp: 1500, unclamped: 7, actual: 3, ttlSeconds: 60 })
  await store.appendTimeSlotBucket({ applicationId: appId, timestamp: 2500, unclamped: 9, actual: 5, ttlSeconds: 60 })

  const b = await store.getTimeSlotBucket(appId)
  assert.equal(b.slotStart, 1000)
  assert.equal(b.isFirstTimeSlot, true)
  assert.deepEqual(b.targets, [
    { timestamp: 1500, unclamped: 7, actual: 3, rps: null, metrics: {} },
    { timestamp: 2500, unclamped: 9, actual: 5, rps: null, metrics: {} }
  ])

  // open a new (non-first) bucket with a seed carrying both values
  await store.createTimeSlotBucket({
    applicationId: appId,
    slotStart: 4000,
    isFirstTimeSlot: false,
    initialPodCounts: { timestamp: 4000, unclamped: 9, actual: 5 },
    ttlSeconds: 60
  })
  const b2 = await store.getTimeSlotBucket(appId)
  assert.equal(b2.slotStart, 4000)
  assert.equal(b2.isFirstTimeSlot, false)
  assert.deepEqual(b2.targets, [{ timestamp: 4000, unclamped: 9, actual: 5, rps: null, metrics: {} }])

  await store.clearBucket(appId)
  assert.equal(await store.getTimeSlotBucket(appId), null)
})

test('bucket entries keep the metrics of each service; old entries read without them', async (t) => {
  const store = new Store(valkeyConnectionString, mockLog())
  t.after(() => store.close())
  const appId = randomUUID()
  const metrics = { 'svc:a': { elu: 0.42, heap: 123456789 }, b: {} }

  await store.createTimeSlotBucket({
    applicationId: appId,
    slotStart: 1000,
    isFirstTimeSlot: false,
    initialPodCounts: { timestamp: 1000, unclamped: 2, actual: 1, rps: null, metrics },
    ttlSeconds: 60
  })
  await store.appendTimeSlotBucket({
    applicationId: appId,
    timestamp: 1500,
    unclamped: 7,
    actual: 3,
    metrics,
    ttlSeconds: 60
  })
  // an entry written before the requests per second and the metrics were added
  await store.valkey.rpush(`${BUCKET_PREFIX}${appId}:targets`, '2500:9:5')
  await store.appendTimeSlotBucket({
    applicationId: appId,
    timestamp: 4500,
    unclamped: 9,
    actual: 5,
    rps: 12.5,
    metrics,
    ttlSeconds: 60
  })

  const b = await store.getTimeSlotBucket(appId)
  assert.deepEqual(b.targets, [
    { timestamp: 1000, unclamped: 2, actual: 1, rps: null, metrics },
    { timestamp: 1500, unclamped: 7, actual: 3, rps: null, metrics },
    { timestamp: 2500, unclamped: 9, actual: 5, rps: null, metrics: {} },
    { timestamp: 4500, unclamped: 9, actual: 5, rps: 12.5, metrics }
  ])
  await store.clearBucket(appId)
})
