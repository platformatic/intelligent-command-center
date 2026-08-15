'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')

const { ecsName } = require('../lib/ecs-name')

test('valid ECS names are unchanged', () => {
  assert.strictEqual(ecsName('my-app_v3'), 'my-app_v3')
})

test('normalised ECS names retain a digest to avoid collisions', () => {
  assert.strictEqual(ecsName('my-app-v1.2.3'), 'my-app-v1-2-3-4f878d')
  assert.notStrictEqual(ecsName('my-app-v1.2.3'), ecsName('my-app-v1-2-3'))
})

test('ECS names are capped at 255 characters without losing uniqueness', () => {
  const first = ecsName(`${'a'.repeat(260)}-one`)
  const second = ecsName(`${'a'.repeat(260)}-two`)

  assert.strictEqual(first.length, 255)
  assert.strictEqual(second.length, 255)
  assert.notStrictEqual(first, second)
})
