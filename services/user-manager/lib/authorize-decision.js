'use strict'

const { applicationIdFromPath } = require('../../../lib/application-id-from-path')
const { isWriteRequest } = require('../../../lib/mutating-routes')
const { roleOnApplication } = require('../../../lib/permissions')

// Routes user-manager serves for the gateway or other services only. A
// browser session must never reach them through the gateway proxy: calling
// /login there would open a session for any email.
const internalOnlyRoutes = [
  /^\/notifications\/internal(\/|$)/,
  /^\/user-manager\/(login|logout|authorize)(\/|$)/,
  /^\/user-manager\/internal(\/|$)/,
  /^\/user-manager\/graphql(\/|$)/
]

// Writes that only ICC services make. Audit events carry the actor in the
// body, so a browser session could forge them.
const internalOnlyWriteRoutes = [
  /^\/api\/updates\/(icc|applications)(\/|$)/,
  /^\/activities\/(events|activities)(\/|$)/
]

// Writes reserved to super-admins: users, teams and system settings.
const globalWriteRoutes = [
  /^\/notifications\/settings(\/|$)/,
  /^\/user-manager\/(users|teams|team-members|team-applications)(\/|$)/,
  /^\/cron\/icc-jobs(\/|$)/,
  /^\/cluster-manager\/recommendations\/[^/]+$/,
  /^\/compliance\/rules(\/|$)/,
  /^\/risk-cold-storage\/sync$/,
  /^\/cluster-manager\/optimize$/,
  /^\/risk-service\/dump$/
]

const createApplicationRoute = /^\/control-plane\/applications\/create$/

// Mutations without an application id in the path whose service resolves
// the application itself and applies `app:write` (Phase 5). The gateway lets
// any authenticated user through and the service makes the final decision.
// Routes not listed need an all-Watts admin grant.
const serviceCheckedRoutes = [
  // services/main: resolves the pod's Watt, or the Watt named in the path.
  [/^\/api\/pods\/[^/]+\/command$/, ['POST']],
  [/^\/api\/workflow\/apps\/[^/]+\/runs\/[^/]+\/(replay|cancel|wake-up)$/, ['POST']],
  // services/metrics: reads sent as POST. `services/metrics` checks app:read
  // on every requested Watt; `services` needs read access to every Watt.
  [/^\/metrics\/services(\/metrics)?$/, ['POST']],
  // services/traffic-inspector: app:write on the Watt in the params, query
  // or recommendation routes.
  [/^\/traffic-inspector\/recommendations\/[^/]+\/interceptor-configs\/[^/]+$/, ['POST']],
  [/^\/traffic-inspector\/recommendations\/apply$/, ['POST']],
  [/^\/traffic-inspector\/recommendations\/[^/]+\/routes\/[^/]+$/, ['PATCH']],
  [/^\/traffic-inspector\/recommendations\/[^/]+$/, ['PATCH']],
  // services/cron: app:write on the job's Watt (from the row). Creating or
  // editing a job is not listed: its callback URL is not validated, and cron
  // calls it without credentials, so an internal URL would be trusted as an
  // ICC service. Those stay with all-Watts admins until callbacks are
  // restricted.
  [/^\/cron\/jobs\/[^/]+$/, ['DELETE']],
  [/^\/cron\/jobs\/[^/]+\/(run|pause|resume)$/, ['GET']],
  [/^\/cron\/messages\/[^/]+\/cancel$/, ['GET']],
  // services/scaler: app:write on the Watt in the body; the pod must belong
  // to it.
  [/^\/scaler\/flamegraphs\/requests$/, ['POST']]
]

function matches (routes, path) {
  for (const route of routes) {
    if (route.test(path)) return true
  }
  return false
}

function isServiceChecked (method, path) {
  for (const [route, methods] of serviceCheckedRoutes) {
    if (route.test(path) && methods.includes(method)) return true
  }
  return false
}

function deny (reason) {
  return { authorized: false, reason }
}

// Decides a cookie request. `user` is the freshly loaded database row and
// `grants` its grant set.
function decide ({ user, grants, method, path }) {
  const verb = (method || '').toUpperCase()
  const p = (path || '').split('?')[0]

  if (matches(internalOnlyRoutes, p)) return deny('internal-route')
  if (isWriteRequest(verb, p) && matches(internalOnlyWriteRoutes, p)) return deny('internal-route')

  if (user.role === 'super-admin') return { authorized: true }

  const write = isWriteRequest(verb, p)
  const applicationId = applicationIdFromPath(p)

  if (write && matches(globalWriteRoutes, p)) return deny('super-admin-required')

  if (applicationId) {
    const role = roleOnApplication(grants, applicationId)
    if (!role) return deny('no-application-access')
    if (write && role !== 'admin') return deny('application-read-only')
    return { authorized: true }
  }

  if (!write) return { authorized: true }

  if (createApplicationRoute.test(p)) {
    return grants.all === 'admin' ? { authorized: true } : deny('create-application-denied')
  }

  if (isServiceChecked(verb, p)) return { authorized: true }

  // Interim rule for mutations the gateway cannot scope: only admins of an
  // all-Watts team, who could change any Watt anyway.
  if (grants.all === 'admin') return { authorized: true }
  return deny('all-watts-admin-required')
}

module.exports = { decide, serviceCheckedRoutes, globalWriteRoutes, internalOnlyRoutes }
