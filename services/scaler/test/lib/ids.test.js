'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { getSlotId, suggestionIdentity, getSuggestionId, NAMESPACE } = require('../../lib/ids')

const APP = '82b54a39-ad48-4cc5-89d3-fd7e8bb865ee'
const SLOT = Date.UTC(2025, 0, 10, 17, 0) // 2025-01-10T17:00:00Z

test('getSlotId is deterministic and a valid uuid v5', () => {
  const a = getSlotId('stats', APP, SLOT)
  assert.equal(a, getSlotId('stats', APP, SLOT), 'same input → same id')
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('getSlotId is namespaced per table — the same slot never collides across tables', () => {
  const ids = ['slot', 'stats', 'pred', 'sched'].map((t) => getSlotId(t, APP, SLOT))
  assert.equal(new Set(ids).size, 4, 'four tables → four distinct ids for one slot instant')
})

test('getSlotId varies with app and with slot instant', () => {
  const other = '00000000-0000-0000-0000-000000000001'
  assert.notEqual(getSlotId('stats', APP, SLOT), getSlotId('stats', other, SLOT))
  assert.notEqual(getSlotId('stats', APP, SLOT), getSlotId('stats', APP, SLOT + 60000))
})

test('getSlotId accepts a Date as well as epoch ms', () => {
  assert.equal(getSlotId('stats', APP, new Date(SLOT)), getSlotId('stats', APP, SLOT))
})

test('getSlotId rejects an unknown table rather than silently hashing it', () => {
  assert.throws(() => getSlotId('nope', APP, SLOT), /unknown slot table/)
})

test('suggestionIdentity is deterministic and order-insensitive on scopeKeys', () => {
  const a = suggestionIdentity(18, ['dow|5', 'dom|3'])
  const b = suggestionIdentity(18, ['dom|3', 'dow|5']) // sorted internally
  assert.equal(a, b)
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('suggestionIdentity distinguishes slot and scope set', () => {
  assert.notEqual(suggestionIdentity(18, ['dow|5']), suggestionIdentity(19, ['dow|5']))
  assert.notEqual(suggestionIdentity(18, ['dow|5']), suggestionIdentity(18, []))
})

test('the baseline (empty scope set) has a stable identity', () => {
  assert.equal(suggestionIdentity(18, []), suggestionIdentity(18, []))
})

test('getSuggestionId keeps identical patterns separate between applications', () => {
  const otherApplicationId = '00000000-0000-0000-0000-000000000001'
  const identity = suggestionIdentity(18, ['dow|5'])

  assert.equal(getSuggestionId(APP, identity), getSuggestionId(APP, identity))
  assert.notEqual(getSuggestionId(APP, identity), getSuggestionId(otherApplicationId, identity))
})

test('a suggestion identity never collides with a slot id', () => {
  assert.notEqual(suggestionIdentity(18, ['dow|5']), getSlotId('stats', APP, SLOT))
})

test('NAMESPACE is frozen — changing it would orphan every stored id', () => {
  assert.equal(NAMESPACE, 'c1b0a3d4-7e2f-4a91-8b5c-6d0e9f2a3b71')
})
