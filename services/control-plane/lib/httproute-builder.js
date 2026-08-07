'use strict'

const COOKIE_NAME = '__plt_dpl'
const DEFAULT_COOKIE_MAX_AGE = 43200

// Query-string pinning parameter. Not configurable: Next.js hardcodes `dpl` for
// its deploymentId, so an app-specific name could never work for Next apps.
const QUERY_PARAM_NAME = 'dpl'

const URL_REWRITE_FILTER = {
  type: 'URLRewrite',
  urlRewrite: {
    path: {
      type: 'ReplacePrefixMatch',
      replacePrefixMatch: '/'
    }
  }
}

// Escape regex metacharacters so an interpolated value is matched literally in a
// RegularExpression. Version labels can be image tags like `1.2.3`, where an
// unescaped `.` matches any character and would over-match the cookie value
// (routing the wrong version); a stray metacharacter could also break the
// pattern. Only correctness-relevant here (Envoy/RE2 is already ReDoS-safe).
function escapeRe (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// x-deployment-id header match rule: routes a request carrying the explicit
// preview header straight to that version's backend. Used for both draining
// (rollback preview) and staged (pre-approval preview) versions.
function previewRule (pathMatch, version) {
  return {
    matches: [{
      ...pathMatch,
      headers: [{
        name: 'x-deployment-id',
        type: 'Exact',
        value: version.versionId
      }]
    }],
    filters: [URL_REWRITE_FILTER],
    backendRefs: [{
      name: version.serviceName,
      port: version.port
    }]
  }
}

// Cookie-based session pinning rule: routes a request whose __plt_dpl cookie
// names this version straight to its backend. Browsers send cookies on every
// request (including top-level navigations), so this is what makes a version
// testable in a plain browser -- a header rule cannot be, since a browser can't
// set a request header on a navigation. Used for both draining (rollback
// stickiness) and staged (pre-approval preview) versions.
function cookieRule (pathMatch, version, cookieName) {
  return {
    matches: [{
      ...pathMatch,
      headers: [{
        name: 'Cookie',
        type: 'RegularExpression',
        // Gateway controllers (e.g. Envoy) match header RegularExpression as a
        // FULL-string match over the whole Cookie header, so the pattern must
        // tolerate other cookies before/after ours. A substring-style pattern
        // like `(^|;\s*)name=val(;|$)` only matches when our cookie is the only
        // one present, which breaks real browsers that send multiple cookies.
        value: `(.*;\\s*)?${escapeRe(cookieName)}=${escapeRe(version.versionId)}(\\s*;.*)?`
      }]
    }],
    filters: [URL_REWRITE_FILTER],
    backendRefs: [{
      name: version.serviceName,
      port: version.port
    }]
  }
}

// Query-string pinning rule: the client carries its own version in the URL,
// baked into the built assets at build time, so nothing has to set or read a
// cookie. Exact match needs no escaping, unlike the cookie regex above.
function queryRule (pathMatch, version) {
  return {
    matches: [{
      ...pathMatch,
      queryParams: [{
        type: 'Exact',
        name: QUERY_PARAM_NAME,
        value: version.versionId
      }]
    }],
    filters: [URL_REWRITE_FILTER],
    backendRefs: [{
      name: version.serviceName,
      port: version.port
    }]
  }
}

// The two mechanisms are mutually exclusive per application: query mode never
// emits a cookie rule and never sets a cookie, cookie mode never emits a query
// rule. The mode is resolved per application, and one route is built from one mode,
// so no route ever mixes them.
// Nothing therefore depends on Gateway API precedence tie-breaks, and the
// Kubernetes and ECS models stay identical (an ALB cannot set a cookie at all).
//
// In query mode a version is pinnable only if its assets actually carry
// `?dpl=<its own label>`, which holds only when it was built with that label as
// PLT_DEPLOYMENT_ID. `queryCapable` is derived from the build id the pod reports
// at registration, never configured. A version that was not built that way gets
// NO pinning rule -- there is no cookie to fall back to -- so it falls through
// to the default rule and is simply unprotected. Emitting a query rule for it
// instead would look protected while never matching. The gateway plugin warns
// when this happens; see plugins/gateway.js.
function pinningRule (pathMatch, version, routingMode, cookieName) {
  if (routingMode === 'query') {
    return version.queryCapable ? queryRule(pathMatch, version) : null
  }
  return cookieRule(pathMatch, version, cookieName)
}

function buildHTTPRoute ({
  appName,
  namespace,
  hostname = null,
  pathPrefix,
  gateway,
  productionVersion,
  drainingVersions = [],
  stagedVersions = [],
  cookieMaxAge = DEFAULT_COOKIE_MAX_AGE,
  cookieName = COOKIE_NAME,
  routingMode = 'cookie'
}) {
  if (pathPrefix == null && hostname) {
    pathPrefix = '/'
  }

  const pathMatch = { path: { type: 'PathPrefix', value: pathPrefix } }
  const rules = []

  // Staged versions get a pinning rule and a header rule, but NO default rule:
  // they never see client traffic until approved. Only a request that explicitly
  // opts in -- by carrying the pinning cookie or query param, or the
  // x-deployment-id header -- reaches a staged version. In query mode the
  // x-deployment-id rule is what makes a staged version previewable at all, since
  // its own `?dpl` only pins the assets of a page already served by it.
  for (const version of stagedVersions) {
    const pinning = pinningRule(pathMatch, version, routingMode, cookieName)
    if (pinning) rules.push(pinning)
    rules.push(previewRule(pathMatch, version))
  }

  for (const version of drainingVersions) {
    const pinning = pinningRule(pathMatch, version, routingMode, cookieName)
    if (pinning) rules.push(pinning)
    rules.push(previewRule(pathMatch, version))
  }

  // Default rule: the production version. Query mode sets no cookie at all --
  // the client carries its version in the URL, so there is nothing to issue.
  const defaultFilters = [URL_REWRITE_FILTER]

  if (routingMode !== 'query') {
    defaultFilters.push({
      type: 'ResponseHeaderModifier',
      responseHeaderModifier: {
        add: [{
          name: 'Set-Cookie',
          value: `${cookieName}=${productionVersion.versionId}; Path=${pathPrefix}; HttpOnly; Secure; SameSite=Lax; Max-Age=${cookieMaxAge}`
        }]
      }
    })
  }

  rules.push({
    matches: [{ ...pathMatch }],
    backendRefs: [{
      name: productionVersion.serviceName,
      port: productionVersion.port
    }],
    filters: defaultFilters
  })

  const spec = {
    parentRefs: [{
      kind: 'Gateway',
      name: gateway.name,
      namespace: gateway.namespace
    }],
    rules
  }

  if (hostname) {
    spec.hostnames = [hostname]
  }

  return {
    apiVersion: 'gateway.networking.k8s.io/v1',
    kind: 'HTTPRoute',
    metadata: {
      name: appName,
      namespace,
      labels: {
        'plt.dev/managed-by': 'icc',
        'plt.dev/application': appName
      }
    },
    spec
  }
}

module.exports = { buildHTTPRoute }
