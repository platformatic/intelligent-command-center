// Watches every fetch for a 403 or a 401. A 403 means the user's grants
// changed (or the UI offered something it should not have), so the caller
// refreshes the grants and the visible Watt lists. A 401 means the session
// may be gone, for example because the account was removed. Installed once,
// from App.jsx.
let installed = false

export function isForbiddenStatus (status) {
  return status === 403
}

export function isUnauthorizedStatus (status) {
  return status === 401
}

function urlOf (input) {
  if (typeof input === 'string') return input
  return input?.url ?? String(input ?? '')
}

export function installForbiddenWatcher (onForbidden, target = globalThis, onUnauthorized = null) {
  if (installed || typeof target.fetch !== 'function') return
  installed = true
  const originalFetch = target.fetch.bind(target)
  target.fetch = async (...args) => {
    const response = await originalFetch(...args)
    try {
      if (isForbiddenStatus(response?.status)) {
        onForbidden(response, args[0])
      } else if (onUnauthorized && isUnauthorizedStatus(response?.status)) {
        onUnauthorized(response, urlOf(args[0]))
      }
    } catch (err) {
      console.error(`Error handling a ${response?.status} response`, err)
    }
    return response
  }
}
