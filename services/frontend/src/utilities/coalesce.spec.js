import { test, expect, vi, beforeEach, afterEach } from 'vitest'
import { createCoalescedRunner } from './coalesce'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

test('runs at most once per interval, with one trailing run', async () => {
  const fn = vi.fn(async () => {})
  const runner = createCoalescedRunner(fn, { interval: 5000 })

  runner.trigger()
  await vi.advanceTimersByTimeAsync(0)
  expect(fn).toHaveBeenCalledTimes(1)

  // A burst inside the window is coalesced into one trailing run.
  runner.trigger()
  runner.trigger()
  runner.trigger()
  await vi.advanceTimersByTimeAsync(1000)
  expect(fn).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(4000)
  expect(fn).toHaveBeenCalledTimes(2)

  // Nothing else is pending.
  await vi.advanceTimersByTimeAsync(20000)
  expect(fn).toHaveBeenCalledTimes(2)
})

test('a trigger during a run schedules one more run after it', async () => {
  let release
  const fn = vi.fn(() => new Promise((resolve) => { release = resolve }))
  const runner = createCoalescedRunner(fn, { interval: 5000 })

  runner.trigger()
  runner.trigger()
  expect(fn).toHaveBeenCalledTimes(1)
  release()
  await vi.advanceTimersByTimeAsync(5000)
  expect(fn).toHaveBeenCalledTimes(2)
  release()
})

test('a failing run does not stop later runs', async () => {
  const fn = vi.fn(async () => { throw new Error('boom') })
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const runner = createCoalescedRunner(fn, { interval: 1000 })
  runner.trigger()
  await vi.advanceTimersByTimeAsync(1500)
  runner.trigger()
  await vi.advanceTimersByTimeAsync(0)
  expect(fn).toHaveBeenCalledTimes(2)
  spy.mockRestore()
})
