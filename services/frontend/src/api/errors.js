// A 403 from a Watt route: the Watt is not visible to the current user.
export class AccessDeniedError extends Error {
  constructor (message = 'You do not have access to this Watt', applicationId = null) {
    super(message)
    this.name = 'AccessDeniedError'
    this.status = 403
    this.code = 'ICC_ACCESS_DENIED'
    this.applicationId = applicationId
  }
}

const ACCESS_DENIED_CODES = ['ICC_ACCESS_DENIED', 'PLT_ICC_PERMISSION_DENIED', 'PLT_MAIN_UNAUTHORIZED']

// Matches our own error, errors thrown by callApi (which carry `status` and
// `code`) and route error responses with status 403.
export function isAccessDenied (error) {
  if (!error) return false
  if (error.status === 403) return true
  return ACCESS_DENIED_CODES.includes(error.code)
}
