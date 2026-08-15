'use strict'

const { createError } = require('@fastify/error')

const ERROR_PREFIX = 'PLT_CRON'

const errors = {
  MessageNotFoundError: createError(
    `${ERROR_PREFIX}_MESSAGE_NOT_FOUND`, 'Message %s not found', 404
  ),
  ApplicationNotActiveError: createError(
    `${ERROR_PREFIX}_APPLICATION_NOT_ACTIVE`,
    'Application %s does not exist or has been archived', 404
  )
}

module.exports = errors
