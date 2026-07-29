'use strict'

const assert = require('node:assert')
const test = require('node:test')
const { validate } = require('../lib/watt-websocket-schemas')

test('validates incoming command result and subscription frames', () => {
  assert.strictEqual(validate('result', {
    requestId: 'request-1',
    success: true,
    result: { executed: true }
  }), null)
  assert.match(validate('result', { requestId: 'request-1', result: {} }), /success/)

  assert.strictEqual(validate('subscription', {
    command: 'subscribe',
    topic: '/config'
  }), null)
  assert.match(validate('subscription', { command: 'subscribe' }), /topic/)
})
