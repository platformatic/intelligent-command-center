'use strict'

const { createError } = require('@fastify/error')

const ERROR_PREFIX = 'PLT_CRON'

const errors = {
  MessageNotFoundError: createError(
    `${ERROR_PREFIX}_MESSAGE_NOT_FOUND`, 'Message %s not found', 404
  )
}

module.exports = errors
