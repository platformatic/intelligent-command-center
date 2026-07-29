'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { retry } = require('../../plugins/utils')

test('retry uses exponential timeouts and calls onError', async () => {
  let attemptsCount = 0
  const errors = []

  const result = await retry(async () => {
    attemptsCount++
    if (attemptsCount < 4) throw new Error('boom')
    return 'done'
  }, {
    retries: 3,
    minTimeout: 1,
    maxTimeout: 2,
    onError: (err, retryDetails) => {
      errors.push({ message: err.message, ...retryDetails })
    }
  })

  assert.equal(result, 'done')
  assert.equal(attemptsCount, 4)
  assert.deepEqual(errors, [
    {
      message: 'boom',
      attemptNumber: 1,
      retriesLeft: 3,
      retryTimeout: 1
    },
    {
      message: 'boom',
      attemptNumber: 2,
      retriesLeft: 2,
      retryTimeout: 2
    },
    {
      message: 'boom',
      attemptNumber: 3,
      retriesLeft: 1,
      retryTimeout: 2
    }
  ])
})
