'use strict'
const { createError } = require('@fastify/error')

const ERROR_PREFIX = 'PLT_MAIN'

const errors = {
  DemoLoginError: createError(
    `${ERROR_PREFIX}_DEMO_LOGIN_ERROR`, 'Please login with Google or GitHub.', 400
  ),
  DevLoginDisabledError: createError(
    `${ERROR_PREFIX}_DEV_LOGIN_DISABLED`, 'Development login is disabled.', 404
  ),
  DevLoginInvalidEmailError: createError(
    `${ERROR_PREFIX}_DEV_LOGIN_INVALID_EMAIL`, 'Invalid email %s', 400
  ),
  UnauthorizedRouteError: createError(
    `${ERROR_PREFIX}_UNAUTHORIZED`, 'You are not authorized to perform %s %s', 403
  ),
  MissingSessionCookie: createError(
    `${ERROR_PREFIX}_MISSING_SESSION_COOKIE`, 'Missing session cookie from user-manager'
  ),
  // The identity provider accepted the login, but no ICC account exists for
  // that email: the person was never invited.
  UnknownUserLoginError: createError(
    `${ERROR_PREFIX}_UNKNOWN_USER`, '%s', 403
  ),
  // user-manager refused an OIDC login. The error has a `reason`, the
  // `error` query parameter of the login page.
  SsoLoginRefusedError: createError(
    `${ERROR_PREFIX}_SSO_LOGIN_REFUSED`, '%s', 403
  ),
  LoginError: createError(
    `${ERROR_PREFIX}_LOGIN_ERROR`, 'Login error: %s'
  ),
  UserManagerError: createError(
    `${ERROR_PREFIX}_USER_MANAGER_ERROR`, 'Error from user-manager: %s'
  ),
  UnknownResponseFromAuthorizeError: createError(
    `${ERROR_PREFIX}_UNKNOWN_RESPONSE_FROM_AUTHORIZE_ENDPOINT`,
    'Unknown response from /authorize endpoint: %s',
    401
  ),
  InvalidApiKeyError: createError(
    `${ERROR_PREFIX}_INVALID_API_KEY_ERROR`, 'Invalid API key provided.', 401
  ),
  MissingAuthCredentialsError: createError(
    `${ERROR_PREFIX}_MISSING_AUTH_CREDENTIALS`, 'Missing authorization credentials', 401
  ),
  UnauthorizedError: createError(
    `${ERROR_PREFIX}_UNAUTHORIZED`, 'Unauthorized API call.', 401
  ),
  FailedToGetMachineDetailsError: createError(
    `${ERROR_PREFIX}_FAILED_TO_GET_MACHINE_DETAILS`, 'Failed to get machine details: %s', 500
  ),
  NoActiveApplicationConnectionError: createError(
    `${ERROR_PREFIX}_NO_ACTIVE_APPLICATION_CONNECTION`, 'No active connection for application %s', 503
  ),
  NoActiveMachineConnectionError: createError(
    `${ERROR_PREFIX}_NO_ACTIVE_MACHINE_CONNECTION`, 'No active connection for machine %s', 503
  )
}

module.exports = errors
