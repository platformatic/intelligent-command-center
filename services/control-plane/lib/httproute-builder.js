'use strict'

const {
  buildRoutePlan,
  DEFAULT_COOKIE_NAME,
  DEFAULT_COOKIE_MAX_AGE
} = require('./route-plan')

// Kubernetes renderer for a route plan (lib/route-plan.js). The plan decides
// which versions are reachable and how a client names one; everything here is
// Gateway API shape. Keeping the two apart is what lets a second renderer emit
// ALB listener rules from the same plan without duplicating the routing rules.

const COOKIE_NAME = DEFAULT_COOKIE_NAME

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

// Render one plan match into a Gateway API `matches` entry. Every match is
// anchored on the path prefix, which is what scopes the route to this app.
function renderMatch (match, pathMatch) {
  switch (match.kind) {
    case 'queryParam':
      // Exact match needs no escaping, unlike the cookie regex below.
      return {
        ...pathMatch,
        queryParams: [{ type: 'Exact', name: match.name, value: match.value }]
      }

    case 'cookie':
      // Gateway controllers (e.g. Envoy) match header RegularExpression as a
      // FULL-string match over the whole Cookie header, so the pattern must
      // tolerate other cookies before/after ours. A substring-style pattern
      // like `(^|;\s*)name=val(;|$)` only matches when our cookie is the only
      // one present, which breaks real browsers that send multiple cookies.
      return {
        ...pathMatch,
        headers: [{
          name: 'Cookie',
          type: 'RegularExpression',
          value: `(.*;\\s*)?${escapeRe(match.name)}=${escapeRe(match.value)}(\\s*;.*)?`
        }]
      }

    case 'header':
      return {
        ...pathMatch,
        headers: [{ name: match.name, type: 'Exact', value: match.value }]
      }

    case 'default':
      return { ...pathMatch }

    default:
      throw new Error(`unsupported route plan match kind: ${match.kind}`)
  }
}

function renderRule (rule, plan, pathMatch) {
  const filters = [URL_REWRITE_FILTER]

  if (rule.issueCookie) {
    filters.push({
      type: 'ResponseHeaderModifier',
      responseHeaderModifier: {
        add: [{
          name: 'Set-Cookie',
          value: `${plan.cookieName}=${rule.versionId}; Path=${plan.pathPrefix}; HttpOnly; Secure; SameSite=Lax; Max-Age=${plan.cookieMaxAge}`
        }]
      }
    })
  }

  return {
    matches: [renderMatch(rule.match, pathMatch)],
    backendRefs: [{ name: rule.backend.serviceName, port: rule.backend.port }],
    filters
  }
}

function renderHTTPRoute (plan, gateway) {
  const pathMatch = { path: { type: 'PathPrefix', value: plan.pathPrefix } }

  const spec = {
    parentRefs: [{
      kind: 'Gateway',
      name: gateway.name,
      namespace: gateway.namespace
    }],
    rules: plan.rules.map(rule => renderRule(rule, plan, pathMatch))
  }

  if (plan.hostname) {
    spec.hostnames = [plan.hostname]
  }

  return {
    apiVersion: 'gateway.networking.k8s.io/v1',
    kind: 'HTTPRoute',
    metadata: {
      name: plan.appName,
      namespace: plan.namespace,
      labels: {
        'plt.dev/managed-by': 'icc',
        'plt.dev/application': plan.appName
      }
    },
    spec
  }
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
  const plan = buildRoutePlan({
    appName,
    namespace,
    hostname,
    pathPrefix,
    productionVersion,
    drainingVersions,
    stagedVersions,
    cookieMaxAge,
    cookieName,
    routingMode
  })

  return renderHTTPRoute(plan, gateway)
}

module.exports = { buildHTTPRoute, renderHTTPRoute }
