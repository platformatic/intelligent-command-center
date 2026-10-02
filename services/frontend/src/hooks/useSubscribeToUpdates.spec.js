import { test, expect } from 'vitest'
import { updatesUrl } from './useSubscribeToUpdates'

test('the updates URL uses the websocket scheme', () => {
  expect(updatesUrl('https://icc.plt')).toBe('wss://icc.plt/api/updates/icc')
  expect(updatesUrl('http://localhost:3042')).toBe('ws://localhost:3042/api/updates/icc')
})
