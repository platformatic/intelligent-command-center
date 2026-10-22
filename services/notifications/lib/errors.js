'use strict'

const { createError } = require('@fastify/error')

const ERROR_PREFIX = 'PLT_NOTIFICATIONS'

module.exports = {
  InvalidProviders: createError(
    `${ERROR_PREFIX}_INVALID_PROVIDERS`,
    'Notification providers must contain only email and slack',
    400
  ),
  InvalidEmailRecipient: createError(
    `${ERROR_PREFIX}_INVALID_EMAIL_RECIPIENT`,
    'Notification recipients must be email addresses without display names',
    400
  ),
  InvalidSourceService: createError(
    `${ERROR_PREFIX}_INVALID_SOURCE_SERVICE`,
    'Notification source services must be ICC service names',
    400
  ),
  EmailNotConfigured: createError(
    `${ERROR_PREFIX}_EMAIL_NOT_CONFIGURED`,
    'Email requires SMTP host, sender, and at least one recipient',
    400
  ),
  InvalidSmtpCredentials: createError(
    `${ERROR_PREFIX}_INVALID_SMTP_CREDENTIALS`,
    'SMTP username and password must be configured together',
    400
  ),
  SlackNotConfigured: createError(
    `${ERROR_PREFIX}_SLACK_NOT_CONFIGURED`,
    'Slack requires a bot token and channel',
    400
  ),
  EmailRecipientsRejected: createError(
    `${ERROR_PREFIX}_EMAIL_RECIPIENTS_REJECTED`,
    'SMTP rejected one or more recipients',
    502
  ),
  SlackRequestFailed: createError(
    `${ERROR_PREFIX}_SLACK_REQUEST_FAILED`,
    'Slack returned HTTP %s',
    502
  ),
  SlackNotificationRejected: createError(
    `${ERROR_PREFIX}_SLACK_NOTIFICATION_REJECTED`,
    'Slack rejected the notification: %s',
    502
  )
}
