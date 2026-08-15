'use strict'

// Provider-neutral description of how an application's traffic should be split
// across its versions. ICC renders it into a Gateway API HTTPRoute through
// httproute-builder.js; Machinist renders it into ALB listener rules. The data
// model itself remains independent of Kubernetes and AWS.
//
// The plan is an ORDERED list of rules. Order is meaningful: the Gateway API
// evaluates rules in array order, and the ALB renderer assigns ascending
// priorities from it. The default rule is always last, because every other rule
// is a more specific match that must win.

// Next.js hardcodes `dpl` for its deploymentId, so an app-specific name could
// never work for Next apps. Not configurable for that reason.
const QUERY_PARAM_NAME = 'dpl'
const PREVIEW_HEADER_NAME = 'x-deployment-id'
const DEFAULT_COOKIE_NAME = '__plt_dpl'
const DEFAULT_COOKIE_MAX_AGE = 43200

// Match kinds a renderer must handle:
//   { kind: 'queryParam', name, value }  exact match on a query parameter
//   { kind: 'cookie',     name, value }  the named cookie carries this value
//   { kind: 'header',     name, value }  exact match on a request header
//   { kind: 'default' }                  matches anything not matched above

function backendFor (version) {
  return { serviceName: version.serviceName, port: version.port }
}

// How a client carries its version, or null when it cannot carry one at all.
//
// In query mode a version is pinnable only if its assets actually carry
// `?dpl=<its own label>`, which holds only when it was built with that label as
// PLT_DEPLOYMENT_ID. `queryCapable` is evidence derived from the id the pod
// reports at registration, never configuration. A version that was not built
// that way gets NO pinning rule -- there is no cookie to fall back to, because
// the modes are exclusive -- so it falls through to the default rule and is
// simply unprotected. Emitting a rule for it anyway would look like protection
// while never matching.
function pinningMatch (version, routingMode, cookieName) {
  if (routingMode === 'query') {
    if (!version.queryCapable) return null
    return { kind: 'queryParam', name: QUERY_PARAM_NAME, value: version.versionId }
  }
  return { kind: 'cookie', name: cookieName, value: version.versionId }
}

function buildRoutePlan ({
  appName,
  namespace,
  hostname = null,
  pathPrefix,
  productionVersion,
  drainingVersions = [],
  stagedVersions = [],
  cookieMaxAge = DEFAULT_COOKIE_MAX_AGE,
  cookieName = DEFAULT_COOKIE_NAME,
  routingMode = 'cookie'
}) {
  // A hostname-routed app has no prefix to strip, so it serves from the root.
  if (pathPrefix == null && hostname) {
    pathPrefix = '/'
  }

  const rules = []

  // Staged versions come first and get a pinning rule plus a preview rule, but
  // never the default: they see no client traffic until approved. Only a request
  // that explicitly opts in reaches them. In query mode the preview header is
  // what makes a staged version reachable at all, since its own `?dpl` only pins
  // the assets of a page that version already served -- and it has served none.
  //
  // Draining versions follow, with the same pair. They also keep the preview
  // rule so a rollback can be checked before it is made active.
  for (const version of [...stagedVersions, ...drainingVersions]) {
    const pinning = pinningMatch(version, routingMode, cookieName)
    if (pinning) {
      rules.push({ match: pinning, backend: backendFor(version), versionId: version.versionId })
    }
    rules.push({
      match: { kind: 'header', name: PREVIEW_HEADER_NAME, value: version.versionId },
      backend: backendFor(version),
      versionId: version.versionId
    })
  }

  // The default rule carries the production version. `issueCookie` is false in
  // query mode: the client already carries its version in the URL, so there is
  // nothing to issue, and an ALB could not issue it anyway.
  rules.push({
    match: { kind: 'default' },
    backend: backendFor(productionVersion),
    versionId: productionVersion.versionId,
    issueCookie: routingMode !== 'query'
  })

  return {
    appName,
    namespace,
    hostname,
    pathPrefix,
    routingMode,
    cookieName,
    cookieMaxAge,
    rules
  }
}

module.exports = {
  buildRoutePlan,
  QUERY_PARAM_NAME,
  PREVIEW_HEADER_NAME,
  DEFAULT_COOKIE_NAME,
  DEFAULT_COOKIE_MAX_AGE
}
