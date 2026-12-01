import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPoller } from './poller.js'

// A request which completes when the test says so
function deferred () {
  let resolve
  const promise = new Promise(_resolve => { resolve = _resolve })
  return { promise, resolve }
}

test('a request slower than the interval is applied, and the polls which overlap it are skipped', async () => {
  const poller = createPoller()
  const applied = []
  const slow = deferred()
  let started = 0

  const run = async (isCurrent) => {
    const id = ++started
    await slow.promise
    if (isCurrent()) applied.push(id)
  }

  poller.invalidate()
  const first = poller.poll(run)

  // Two intervals pass while the first request runs
  assert.equal(await poller.poll(run), false)
  assert.equal(await poller.poll(run), false)
  assert.equal(started, 1)

  slow.resolve()
  assert.equal(await first, true)
  assert.deepEqual(applied, [1])

  // The next poll runs again
  assert.equal(await poller.poll(run), true)
  assert.deepEqual(applied, [1, 2])
})

test('a change of the query starts its request at once and drops the answer of the one running', async () => {
  const poller = createPoller()
  const applied = []
  const old = deferred()

  poller.invalidate()
  const first = poller.poll(async (isCurrent) => { await old.promise; if (isCurrent()) applied.push('old') })

  poller.invalidate()
  assert.equal(await poller.poll(async (isCurrent) => { if (isCurrent()) applied.push('new') }), true)
  assert.deepEqual(applied, ['new'])

  // The old answer arrives last, and is dropped; the polls of the new query are not blocked by it
  old.resolve()
  await first
  assert.deepEqual(applied, ['new'])
  assert.equal(await poller.poll(async (isCurrent) => { if (isCurrent()) applied.push('newer') }), true)
  assert.deepEqual(applied, ['new', 'newer'])
})

test('a request which fails does not block the next poll', async () => {
  const poller = createPoller()
  poller.invalidate()
  await assert.rejects(poller.poll(async () => { throw new Error('boom') }), /boom/)
  assert.equal(await poller.poll(async () => {}), true)
})
