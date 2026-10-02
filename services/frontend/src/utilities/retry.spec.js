import { test, expect } from 'vitest'
import { retryOnce } from './retry'

test('returns the first result without retrying', async () => {
  let calls = 0
  const result = await retryOnce(async () => { calls++; return 'ok' }, 1)
  expect(result).toBe('ok')
  expect(calls).toBe(1)
})

test('retries once after a failure', async () => {
  let calls = 0
  const result = await retryOnce(async () => {
    calls++
    if (calls === 1) throw new Error('boom')
    return 'ok'
  }, 1)
  expect(result).toBe('ok')
  expect(calls).toBe(2)
})

test('reports the second failure', async () => {
  let calls = 0
  await expect(retryOnce(async () => { calls++; throw new Error(`boom ${calls}`) }, 1)).rejects.toThrow('boom 2')
  expect(calls).toBe(2)
})
