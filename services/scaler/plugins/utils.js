'use strict'

const { setTimeout: sleep } = require('node:timers/promises')

async function retry (
  operation,
  { retries, minTimeout, maxTimeout, onError, signal }
) {
  let retriesCount = 0
  let timeout = minTimeout

  while (true) {
    try {
      return await operation()
    } catch (err) {
      const retriesLeft = retries - retriesCount
      const retryTimeout = retriesLeft > 0 ? timeout : null
      await onError?.(err, {
        attemptNumber: retriesCount + 1,
        retriesLeft,
        retryTimeout
      })
      if (retriesCount >= retries) throw err

      await sleep(timeout, null, { signal })
      retriesCount++
      timeout = Math.min(timeout * 2, maxTimeout)
    }
  }
}

module.exports = { retry }
