'use strict'
const { createError } = require('@fastify/error')

const ERROR_PREFIX = 'PLT_USER_MANAGER'

const errors = {
  UnknownUserError: createError(
    `${ERROR_PREFIX}_UNKNOWN_USER`, 'Unknown user %s', 403
  ),
  MissingCredentialsError: createError(
    `${ERROR_PREFIX}_MISSING_CREDENTIALS`, 'Missing session cookie', 400
  ),
  SessionUserNotFoundError: createError(
    `${ERROR_PREFIX}_SESSION_USER_NOT_FOUND`, 'The session user no longer exists', 401
  ),
  UserNotFoundError: createError(
    `${ERROR_PREFIX}_USER_NOT_FOUND`, 'User %s not found', 404
  ),
  InternalRouteError: createError(
    `${ERROR_PREFIX}_INTERNAL_ROUTE`, 'This route is reserved to ICC services', 403
  ),
  SuperAdminRequiredError: createError(
    `${ERROR_PREFIX}_SUPER_ADMIN_REQUIRED`, 'Only a super-admin can %s', 403
  ),
  ForbiddenError: createError(
    `${ERROR_PREFIX}_FORBIDDEN`, '%s', 403
  ),
  InvalidRoleError: createError(
    `${ERROR_PREFIX}_INVALID_ROLE`, 'Invalid role %s, expected one of %s', 400
  ),
  LastSuperAdminError: createError(
    `${ERROR_PREFIX}_LAST_SUPER_ADMIN`, 'Cannot remove or demote the last super-admin', 400
  ),
  SelfModificationError: createError(
    `${ERROR_PREFIX}_SELF_MODIFICATION`, 'You cannot %s your own account', 400
  ),
  UserAlreadyExistsError: createError(
    `${ERROR_PREFIX}_USER_ALREADY_EXISTS`, 'User with email %s already exists', 409
  ),
  InvalidTeamError: createError(
    `${ERROR_PREFIX}_INVALID_TEAM`, 'Invalid team: %s', 400
  ),
  TeamNotFoundError: createError(
    `${ERROR_PREFIX}_TEAM_NOT_FOUND`, 'Team %s not found', 404
  ),
  TeamNameConflictError: createError(
    `${ERROR_PREFIX}_TEAM_NAME_CONFLICT`, 'A team named %s already exists', 409
  ),
  MembershipNotFoundError: createError(
    `${ERROR_PREFIX}_MEMBERSHIP_NOT_FOUND`, 'User %s is not a member of team %s', 404
  ),
  InvalidApplicationError: createError(
    `${ERROR_PREFIX}_INVALID_APPLICATION`, 'Application %s does not exist or is archived', 400
  ),
  InvalidEmailError: createError(
    `${ERROR_PREFIX}_INVALID_EMAIL`, 'Invalid email %s', 400
  ),
  SsoEmailMissingError: createError(
    `${ERROR_PREFIX}_SSO_EMAIL_MISSING`, 'The identity provider sent no email', 403
  ),
  SsoEmailUnverifiedError: createError(
    `${ERROR_PREFIX}_SSO_EMAIL_UNVERIFIED`, 'The email %s is not verified by the identity provider', 403
  ),
  SsoIdentityConflictError: createError(
    `${ERROR_PREFIX}_SSO_IDENTITY_CONFLICT`, 'The account of %s is bound to another identity', 409
  ),
  SsoAccountBoundError: createError(
    `${ERROR_PREFIX}_SSO_ACCOUNT_BOUND`, 'The account of %s logs in with SSO', 403
  ),
  SsoNotAvailableError: createError(
    `${ERROR_PREFIX}_SSO_NOT_AVAILABLE`, 'The OIDC login is not available in the OSS version of ICC', 501
  )
}

module.exports = errors
