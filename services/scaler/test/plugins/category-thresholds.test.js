'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { buildServerWithPlugins } = require('../helper')

const envPlugin = require('../../plugins/env')
const patternConfigPlugin = require('../../plugins/planner/pattern-config')
const categoryThresholdsPlugin = require('../../plugins/planner/category-thresholds')
const { getSlotId } = require('../../lib/ids')

const WINDOW_MS = 15 * 60 * 1000 // default PLT_SCALER_TIME_WINDOW_MINUTES

// Seed one application's window pods (all within the last year) so updateCategoryThresholds sees
// them.
// A level is a number (actual == pods) or { pods, actual } when the two series differ.
async function seed (entities, appId, levels) {
  const now = Date.now()
  const inputs = levels.map((lvl, i) => {
    const pods = typeof lvl === 'number' ? lvl : lvl.pods
    const actual = typeof lvl === 'number' ? lvl : lvl.actual
    const slotStart = now - (i + 1) * WINDOW_MS
    return {
      id: getSlotId('stats', appId, slotStart),
      applicationId: appId,
      slotStart: new Date(slotStart),
      slotEnd: new Date(slotStart + WINDOW_MS),
      slotOfDay: (i % 96) + 1,
      localSlotOfDay: (i % 96) + 1,
      pods,
      actualPods: actual
    }
  })
  for (let i = 0; i < inputs.length; i += 500) {
    await entities.timeWindowStat.insert({ inputs: inputs.slice(i, i + 500) })
  }
}

// A pod count's category: 1 + the index of the first threshold it is below.
function getCategory (thresholds, pods) {
  const index = thresholds.findIndex((threshold) => pods < threshold)
  return (index === -1 ? thresholds.length : index) + 1
}

test('category-thresholds — black box through updateCategoryThresholds', async (t) => {
  const server = await buildServerWithPlugins(t, {}, [
    envPlugin,
    patternConfigPlugin,
    categoryThresholdsPlugin
  ])
  const { entities, db, sql } = server.platformatic
  const BASELINE = 2
  const apps = []
  const fresh = () => { const id = randomUUID(); apps.push(id); return id }

  await t.test('an app with no windows returns null and does not error', async () => {
    assert.equal(await server.updateCategoryThresholds(randomUUID()), null)
  })

  await t.test('a flat app is all baseline', async () => {
    const appId = fresh()
    await seed(entities, appId, Array(40).fill(7))
    const thresholds = await server.updateCategoryThresholds(appId)
    assert.equal(getCategory(thresholds, 7), BASELINE)
  })

  await t.test('a production histogram gets its thresholds', async () => {
    const appId = fresh()
    const podWindowCounts = [
      [1, 6], [2, 197], [3, 417], [4, 204], [9, 239], [10, 497], [11, 246], [12, 18], [13, 38], [14, 22],
      [15, 18], [16, 49], [17, 23], [18, 6], [19, 47], [20, 30], [21, 29], [22, 42], [23, 20], [24, 6],
      [25, 3], [26, 2], [27, 5], [28, 5], [29, 12]
    ]
    await seed(entities, appId, podWindowCounts.flatMap(([pods, windows]) => Array(windows).fill(pods)))
    assert.deepEqual(await server.updateCategoryThresholds(appId), [8, 13, 21])
  })

  await t.test('a small bump on a big app stays green; a big spike is warmer', async () => {
    const appId = fresh()
    // rests at 100: noise is 20 (0.2 × 100), so green is 80..120
    await seed(entities, appId, [...Array(100).fill(100), ...Array(5).fill(108), ...Array(5).fill(140)])
    const thresholds = await server.updateCategoryThresholds(appId)
    assert.equal(getCategory(thresholds, 100), BASELINE, 'resting level is baseline')
    assert.equal(getCategory(thresholds, 108), BASELINE, 'a small bump is noise')
    assert.equal(getCategory(thresholds, 140), 3, 'a lone spike group is category 3')
  })

  await t.test('resting level is baseline; busier is warmer, quieter is cooler', async () => {
    const appId = fresh()
    await seed(entities, appId, [...Array(100).fill(10), ...Array(30).fill(40), ...Array(20).fill(2)])
    const thresholds = await server.updateCategoryThresholds(appId)
    assert.equal(getCategory(thresholds, 10), BASELINE)
    assert.ok(getCategory(thresholds, 40) > BASELINE, 'busy is warmer')
    assert.ok(getCategory(thresholds, 2) < BASELINE, 'quiet is cooler')
  })

  await t.test('thresholds never decrease; a wide range reaches the lowest and the top category', async () => {
    const appId = fresh()
    const levels = Array.from({ length: 100 }, (_, i) => Math.floor(i / 2) + 1) // pods 1..50
    await seed(entities, appId, levels)
    const thresholds = await server.updateCategoryThresholds(appId)
    assert.deepEqual(thresholds, thresholds.toSorted((a, b) => a - b))
    assert.equal(getCategory(thresholds, 1), 1)
    assert.equal(getCategory(thresholds, 50), 4)
  })

  await t.test('thresholds and timeWindowMinutes are persisted on the pattern-config blob', async () => {
    const appId = fresh()
    await seed(entities, appId, [...Array(100).fill(10), ...Array(30).fill(40), ...Array(20).fill(2)])
    const returned = await server.updateCategoryThresholds(appId)

    const cfg = (await entities.applicationPatternConfig.find({ where: { applicationId: { eq: appId } }, limit: 1 }))[0].config
    assert.equal(cfg.timeWindowMinutes, 60, 'seeded from env default')
    assert.deepEqual(
      cfg.categoryThresholds.values,
      returned,
      'stored values match what updateCategoryThresholds returned'
    )
    assert.ok(cfg.categoryThresholds.values.every(Number.isInteger), 'thresholds are integers')

    // Re-running refreshes thresholds without clobbering timeWindowMinutes even if the user has
    // customized it — simulate that customization by patching in a different value.
    await server.updateApplicationPatternConfig(appId, { timeWindowMinutes: 30 })
    await server.updateCategoryThresholds(appId)
    const cfg2 = (await entities.applicationPatternConfig.find({ where: { applicationId: { eq: appId } }, limit: 1 }))[0].config
    assert.equal(cfg2.timeWindowMinutes, 30, 'customization survives threshold refresh')
    assert.deepEqual(cfg2.categoryThresholds.values, returned)

    // Deep merge: a partial patch targeting one nested key preserves its siblings.
    await server.updateApplicationPatternConfig(appId, {
      categoryThresholds: { categoriesCount: 3 }
    })
    const cfg3 = (await entities.applicationPatternConfig.find({ where: { applicationId: { eq: appId } }, limit: 1 }))[0].config
    assert.equal(cfg3.categoryThresholds.categoriesCount, 3, 'nested key updated')
    assert.deepEqual(cfg3.categoryThresholds.values, returned, 'sibling values preserved')
    assert.equal(cfg3.timeWindowMinutes, 30, 'top-level sibling preserved')

    // Arrays replace wholesale, not element-merge.
    await server.updateApplicationPatternConfig(appId, {
      categoryThresholds: { values: [1, 2, 3, 4] }
    })
    const cfg4 = (await entities.applicationPatternConfig.find({ where: { applicationId: { eq: appId } }, limit: 1 }))[0].config
    assert.deepEqual(cfg4.categoryThresholds.values, [1, 2, 3, 4], 'array replaced, not merged')
  })

  for (const id of apps) {
    await db.query(sql`DELETE FROM time_window_stats WHERE application_id = ${id}`)
    await db.query(sql`DELETE FROM application_pattern_configs WHERE application_id = ${id}`)
  }
})

test('category-thresholds — from actual_pods, not the unclamped pods', async (t) => {
  const server = await buildServerWithPlugins(t, {}, [
    envPlugin,
    patternConfigPlugin,
    categoryThresholdsPlugin
  ])
  const { entities, db, sql } = server.platformatic
  const appId = randomUUID()
  // 40 pods wanted, but only 2 ran: nothing above green, so no second threshold above it.
  await seed(entities, appId, [
    ...Array(100).fill({ pods: 10, actual: 10 }),
    ...Array(20).fill({ pods: 2, actual: 2 }),
    ...Array(30).fill({ pods: 40, actual: 2 })
  ])
  assert.deepEqual(await server.updateCategoryThresholds(appId), [8, 13, 13])
  await db.query(sql`DELETE FROM time_window_stats WHERE application_id = ${appId}`)
  await db.query(sql`DELETE FROM application_pattern_configs WHERE application_id = ${appId}`)
})
