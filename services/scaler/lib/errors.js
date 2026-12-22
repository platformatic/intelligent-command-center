'use strict'

const createError = require('@fastify/error')

const ERROR_PREFIX = 'PLT_SCALER'

module.exports = {
  FAILED_TO_GET_POD_CONTROLLER: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_POD_CONTROLLER`, 'Failed to get pod controller: %s'
  ),
  FAILED_TO_UPDATE_CONTROLLER: createError(
    `${ERROR_PREFIX}_FAILED_TO_UPDATE_CONTROLLER`, 'Failed to update controller: %s'
  ),
  SCALE_REQUEST_SUPERSEDED: createError(
    `${ERROR_PREFIX}_SCALE_REQUEST_SUPERSEDED`, 'Scale request superseded by a newer request for controller "%s" in namespace "%s"'
  ),
  FAILED_TO_GET_CONTROLLER: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_CONTROLLER`, 'Failed to get controller: %s'
  ),
  APPLICATION_CONTROLLER_NOT_FOUND: createError(
    `${ERROR_PREFIX}_APPLICATION_CONTROLLER_NOT_FOUND`, 'Application controller not found for "%s" application'
  ),
  VERSION_NOT_FOUND: createError(
    `${ERROR_PREFIX}_VERSION_NOT_FOUND`, 'Version "%s" not found for application "%s"', 404
  ),
  VERSION_CONTROLLER_NOT_FOUND: createError(
    `${ERROR_PREFIX}_VERSION_CONTROLLER_NOT_FOUND`, 'Controller not found for version "%s" of application "%s"', 404
  ),
  VERSION_LOOKUP_FAILED: createError(
    `${ERROR_PREFIX}_VERSION_LOOKUP_FAILED`, 'Failed to look up version "%s" of application "%s"', 502
  ),
  INVALID_REQUEST_COUNTS_RANGE: createError(
    `${ERROR_PREFIX}_INVALID_REQUEST_COUNTS_RANGE`, 'Invalid request counts range: "to" (%s) must be after "from" (%s)', 400
  ),
  MISSING_MACHINE_CONTEXT: createError(
    `${ERROR_PREFIX}_MISSING_MACHINE_CONTEXT`, 'Missing machine context'
  ),
  MISSING_MACHINE_ID: createError(
    `${ERROR_PREFIX}_MISSING_MACHINE_ID`, 'Missing machine ID from machine context'
  ),
  SIGNAL_SCALER_EXECUTOR_NOT_INITIALIZED: createError(
    `${ERROR_PREFIX}_SIGNAL_SCALER_EXECUTOR_NOT_INITIALIZED`, 'Signal Scaler executor not initialized'
  ),
  INSTANCE_NOT_FOUND: createError(
    `${ERROR_PREFIX}_INSTANCE_NOT_FOUND`, 'Instance not found for pod "%s"'
  ),
  FLAMEGRAPH_NOT_FOUND: createError(
    `${ERROR_PREFIX}_FLAMEGRAPH_NOT_FOUND`, 'Flamegraph not found: "%s"', 404
  ),
  INVALID_PLANNER_RANGE: createError(
    `${ERROR_PREFIX}_INVALID_PLANNER_RANGE`,
    'The range must end after it starts and cover at most %s days',
    400
  ),
  SCHEDULE_INVALID_TIME: createError(
    `${ERROR_PREFIX}_SCHEDULE_INVALID_TIME`, 'Invalid schedule time: %s', 400
  ),
  SCHEDULE_INVALID_TIMEZONE: createError(
    `${ERROR_PREFIX}_SCHEDULE_INVALID_TIMEZONE`, 'Invalid schedule timezone: "%s"', 400
  ),
  SCHEDULE_INVALID_RECURRENCE: createError(
    `${ERROR_PREFIX}_SCHEDULE_INVALID_RECURRENCE`, 'Invalid schedule recurrence: "%s"', 400
  ),
  SCHEDULE_NOT_FOUND: createError(
    `${ERROR_PREFIX}_SCHEDULE_NOT_FOUND`, 'Schedule not found: "%s"', 404
  ),
  APPLIED_SUGGESTION_LOCKED: createError(
    `${ERROR_PREFIX}_APPLIED_SUGGESTION_LOCKED`,
    'Schedule "%s" was applied from a suggestion and cannot be changed while suggestions are ' +
      'auto-applied: turn auto-apply off to change it',
    409
  ),
  APPLIED_SUGGESTIONS_ORDER_LOCKED: createError(
    `${ERROR_PREFIX}_APPLIED_SUGGESTIONS_ORDER_LOCKED`,
    'Schedules applied from suggestions cannot be reordered while suggestions ' +
      'are auto-applied: turn auto-apply off to reorder them',
    409
  ),
  SCHEDULES_ORDER_CONFLICT: createError(
    `${ERROR_PREFIX}_SCHEDULES_ORDER_CONFLICT`,
    'The order would also change which schedule wins on other days',
    409
  ),
  SCHEDULES_ORDER_INVALID_RANGE: createError(
    `${ERROR_PREFIX}_SCHEDULES_ORDER_INVALID_RANGE`,
    'Invalid order range: "to" (%s) must be after "from" (%s)',
    400
  ),
  SCHEDULES_ORDER_RANGE_TOO_LONG: createError(
    `${ERROR_PREFIX}_SCHEDULES_ORDER_RANGE_TOO_LONG`,
    'Invalid order range: %s to %s is longer than 2 days',
    400
  ),
  SCHEDULE_ENDED: createError(
    `${ERROR_PREFIX}_SCHEDULE_ENDED`, 'The schedule has no run left: its last one ended at %s', 400
  ),
  SCHEDULE_PODS_OUT_OF_LIMITS: createError(
    `${ERROR_PREFIX}_SCHEDULE_PODS_OUT_OF_LIMITS`,
    'Schedule pods %s are outside the application\'s limits, %s to %s',
    400
  ),
  TAG_NOT_FOUND: createError(
    `${ERROR_PREFIX}_TAG_NOT_FOUND`, 'Tag not found: "%s"', 404
  ),
  TAG_NAME_TAKEN: createError(
    `${ERROR_PREFIX}_TAG_NAME_TAKEN`, 'A tag named "%s" already exists', 409
  ),
  DEPLOY_TOKEN_REQUIRED: createError(
    `${ERROR_PREFIX}_DEPLOY_TOKEN_REQUIRED`, 'Deploy-token authentication is required', 401
  ),
  INVALID_TIME_SLOT: createError(
    `${ERROR_PREFIX}_INVALID_TIME_SLOT`,
    'PLT_SCALER_TIME_SLOT_MINUTES must be an integer that divides 60 evenly (1,2,3,4,5,6,10,12,15,20,30,60); got %s'
  ),
  INVALID_TIME_SLOT_TIMEZONE: createError(
    `${ERROR_PREFIX}_INVALID_TIME_SLOT_TIMEZONE`, 'Invalid time slot timezone: %s'
  ),
  INVALID_TIME_WINDOW: createError(
    `${ERROR_PREFIX}_INVALID_TIME_WINDOW`,
    'PLT_SCALER_TIME_WINDOW_MINUTES must be an integer > PLT_SCALER_TIME_SLOT_MINUTES, a multiple of it, and a divisor of 1440; got %s'
  ),
  INVALID_POD_COUNTS: createError(
    `${ERROR_PREFIX}_INVALID_POD_COUNTS`,
    'Pod counts must be non-negative integers; got %s'
  ),
  INVALID_APPLICATION_SETTING: createError(
    `${ERROR_PREFIX}_INVALID_APPLICATION_SETTING`,
    'Invalid application setting: %s',
    400
  ),
  PREDICTIONS_UPDATE_FAILED: createError(
    `${ERROR_PREFIX}_PREDICTIONS_UPDATE_FAILED`,
    'Prediction update failed for %s application(s)'
  )
}
