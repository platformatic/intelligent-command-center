'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildCategoryThresholds } = require('../../../lib/planner/category-thresholds')

// "pods|windows pods|windows ..." → [{ pods, windows }], ascending by pods.
function parsePodWindowCounts (histogram) {
  return histogram.trim().split(/\s+/).map((entry) => {
    const [pods, windows] = entry.split('|').map(Number)
    return { pods, windows }
  })
}

test('a production histogram: one narrow group below green, two above', () => {
  const podWindowCounts = parsePodWindowCounts(`
    1|6 2|197 3|417 4|204 9|239 10|497 11|246 12|18 13|38 14|22 15|18 16|49 17|23 18|6 19|47 20|30 21|29
    22|42 23|20 24|6 25|3 26|2 27|5 28|5 29|12
  `)
  // Median 10 → green 8..12. Below: 1..4. Above: 13..20 and 21..29.
  assert.deepEqual(buildCategoryThresholds(podWindowCounts), [8, 13, 21])
})

test('a small app: every value falls in green', () => {
  const podWindowCounts = parsePodWindowCounts('1|40 2|300 3|120 4|20')
  // Median 2, noise 2 → green 0..4.
  assert.deepEqual(buildCategoryThresholds(podWindowCounts), [0, 5, 5])
})

test('a large app with a wide spread: two groups above green, one below', () => {
  const podWindowCounts = []
  for (let pods = 10; pods <= 120; pods++) {
    const windows = Math.max(1, Math.round(400 * Math.exp(-((pods - 50) ** 2) / 300)))
    podWindowCounts.push({ pods, windows })
  }
  // Median 50, noise 10 → green 40..60. Below: 10..39 (10..24 and 25..39, joined). Above: 61..90 and 91..120.
  assert.deepEqual(buildCategoryThresholds(podWindowCounts), [40, 61, 91])
})

test('nothing above green: categories 3 and 4 are empty', () => {
  const podWindowCounts = parsePodWindowCounts('1|5 2|10 3|10 5|20 6|30 7|10 9|200 10|400')
  // Median 10 → green 8..12. Below: 1..7 (1..3 and 5..7, joined).
  assert.deepEqual(buildCategoryThresholds(podWindowCounts), [8, 13, 13])
})

test('a single value is green', () => {
  assert.deepEqual(buildCategoryThresholds(parsePodWindowCounts('7|100')), [5, 10, 10])
})

test('contiguous groups meet at the upper group\'s lowest value', () => {
  const podWindowCounts = parsePodWindowCounts('20|1000 30|1 31|1 32|1 33|1 34|1 35|1')
  // Median 20 → green 16..24. Above: 30..32 and 33..35.
  assert.deepEqual(buildCategoryThresholds(podWindowCounts), [16, 25, 33])
})
