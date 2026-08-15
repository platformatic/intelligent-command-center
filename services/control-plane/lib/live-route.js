'use strict'

// Reads the live routing a provider reports back, whatever shape it comes in.
//
// Kubernetes returns an HTTPRoute, whose rules name backends by Service name.
// Other providers return the neutral route plan, whose rules name versions
// directly. Both answer the same two questions, which are the only things the
// expiry path actually asks:
//
//   - is this version referenced by the live routing at all?
//   - is it the default backend, i.e. what an unmatched request gets?
//
// Keeping the shape knowledge here means the lifecycle code stays provider-
// agnostic instead of growing a branch at every call site.

function isHTTPRoute (route) {
  return Boolean(route?.spec?.rules)
}

function planRules (route) {
  return route?.rules || []
}

// Does the live routing send anything to this version?
function routeReferencesVersion (route, version) {
  if (!route) return false

  if (isHTTPRoute(route)) {
    for (const rule of route.spec.rules) {
      for (const ref of (rule.backendRefs || [])) {
        if (ref.name === version.serviceName) return true
      }
    }
    return false
  }

  return planRules(route).some(rule => rule.versionId === version.versionLabel)
}

// Is this version the default backend? The default rule is the one with no
// pinning or preview match: on Kubernetes it has no `headers`/`queryParams`
// entry, in a plan its match kind is 'default'.
function routeDefaultsToVersion (route, version) {
  if (!route) return false

  if (isHTTPRoute(route)) {
    for (const rule of route.spec.rules) {
      const match = rule.matches?.[0] || {}
      if (match.headers || match.queryParams) continue
      for (const ref of (rule.backendRefs || [])) {
        if (ref.name === version.serviceName) return true
      }
    }
    return false
  }

  return planRules(route).some(
    rule => rule.match?.kind === 'default' && rule.versionId === version.versionLabel
  )
}

// Has the routing actually been programmed, as opposed to merely submitted?
//
// On Kubernetes the answer lives in the object's status: the controller reports
// `Accepted: True` once it has programmed the route, which closes the window
// between "resource applied" and "traffic flowing". A route plan has no status
// and needs none -- it is read back from the live listener, so its rules exist
// on the load balancer by the time they can be read at all. Reporting false for
// a plan would leave every version stuck in pending-apply forever.
function routeIsAccepted (route) {
  if (!route) return false
  if (isHTTPRoute(route)) {
    for (const parent of (route.status?.parents || [])) {
      for (const cond of (parent.conditions || [])) {
        if (cond.type === 'Accepted' && cond.status === 'True') return true
      }
    }
    return false
  }
  return planRules(route).length > 0
}

module.exports = { routeReferencesVersion, routeDefaultsToVersion, routeIsAccepted }
