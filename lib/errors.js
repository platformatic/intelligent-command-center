'use strict'

const { createError } = require('@fastify/error')

// Errors raised from the helpers in `lib/`, which are shared by several
// services rather than owned by one of them.
const ERROR_PREFIX = 'PLT_ICC'

const errors = {
  ApplicationCheckFailedError: createError(
    `${ERROR_PREFIX}_APPLICATION_CHECK_FAILED`,
    'Failed to check application %s: control-plane responded %s',
    503
  )
}

module.exports = errors
