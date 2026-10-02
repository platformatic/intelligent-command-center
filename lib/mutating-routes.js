'use strict'

// Routes that change state although their verb is a read. Authorization must
// treat them as writes. Paths are matched after the service prefix, the way
// they reach the gateway.
const mutatingGetRoutes = [
  /^\/cron\/jobs\/[^/]+\/(run|pause|resume)$/,
  /^\/cron\/messages\/[^/]+\/cancel$/,
  /^\/risk-cold-storage\/sync$/,
  /^\/cluster-manager\/optimize$/,
  /^\/risk-service\/dump$/
]

const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE']

function isWriteRequest (method, path) {
  const verb = (method || '').toUpperCase()
  if (WRITE_METHODS.includes(verb)) return true
  if (verb !== 'GET') return false
  const p = (path || '').split('?')[0]
  for (const route of mutatingGetRoutes) {
    if (route.test(p)) return true
  }
  return false
}

module.exports = { isWriteRequest, mutatingGetRoutes, WRITE_METHODS }
