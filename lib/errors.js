'use strict'

const { createError } = require('@fastify/error')

// Errors raised from the helpers in `lib/`, which are shared by several
// services rather than owned by one of them.
const ERROR_PREFIX = 'PLT_ICC'

const errors = {
  InvalidNotificationSourceError: createError(
    `${ERROR_PREFIX}_INVALID_NOTIFICATION_SOURCE`,
    'The notifications plugin requires a sourceService ICC service name',
    400
  ),
  MissingNotificationSecretError: createError(
    `${ERROR_PREFIX}_MISSING_NOTIFICATION_SECRET`,
    'PLT_ICC_SESSION_SECRET is required for notifications',
    500
  ),
  NotificationsShuttingDownError: createError(
    `${ERROR_PREFIX}_NOTIFICATIONS_SHUTTING_DOWN`,
    'Notifications are shutting down',
    503
  ),
  NotificationRequestFailedError: createError(
    `${ERROR_PREFIX}_NOTIFICATION_REQUEST_FAILED`,
    'Notification service returned HTTP %s',
    502
  ),
  ApplicationCheckFailedError: createError(
    `${ERROR_PREFIX}_APPLICATION_CHECK_FAILED`,
    'Failed to check application %s: control-plane responded %s',
    503
  ),
  PermissionDeniedError: createError(
    `${ERROR_PREFIX}_PERMISSION_DENIED`,
    'Missing permission %s on application %s',
    403
  ),
  GrantsResolutionFailedError: createError(
    `${ERROR_PREFIX}_GRANTS_RESOLUTION_FAILED`,
    'Failed to resolve grants for user %s: user-manager responded %s',
    503
  )
}

module.exports = errors
