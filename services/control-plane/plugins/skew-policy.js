'use strict'

const fp = require('fastify-plugin')
const errors = require('./errors')

const DEFAULT_COOKIE_NAME = '__plt_dpl'
const MODES = ['observe', 'manage', 'advise']
const ROUTING_MODES = ['cookie', 'query']

// Cookie pinning requires the edge to add a Set-Cookie response header. Only the
// Kubernetes Gateway API can do that; an ALB cannot modify responses at all, so
// on ECS the mode is unsatisfiable rather than merely inadvisable -- the route
// would build cleanly and nothing would ever pin. Keyed on the provider because
// that is what ICC knows; the underlying constraint is a load-balancer capability.
function providerSupportsCookieRouting (provider) {
  return provider === 'k8s'
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  if (!enabled) return

  const provider = app.env.PLT_MACHINIST_PROVIDER
  const cookieRoutingSupported = providerSupportsCookieRouting(provider)

  const clusterDefaults = {
    httpGracePeriodMs: app.env.PLT_SKEW_HTTP_GRACE_PERIOD_MS,
    httpMaxAliveMs: app.env.PLT_SKEW_HTTP_MAX_ALIVE_MS,
    workflowGracePeriodMs: app.env.PLT_SKEW_WORKFLOW_GRACE_PERIOD_MS,
    workflowMaxAliveMs: app.env.PLT_SKEW_WORKFLOW_MAX_ALIVE_MS,
    maxAgeS: app.env.PLT_SKEW_COOKIE_MAX_AGE,
    maxVersions: null,
    cookieName: DEFAULT_COOKIE_NAME,
    autoCleanup: app.env.PLT_SKEW_AUTO_CLEANUP,
    // Per-app config defaults. Each is overridable per app; these cluster
    // defaults preserve today's behavior.
    enabled: true,
    mode: 'observe',
    requiresApproval: false,
    // How clients carry their version. Cluster-wide default; overridable per app
    // so a fleet can migrate to query pinning one application at a time.
    routingMode: app.env.PLT_SKEW_DEFAULT_ROUTING_MODE
  }

  app.decorate('clusterSkewDefaults', clusterDefaults)

  app.decorate('getSkewPolicyOverrides', async (applicationId) => {
    const { entities } = app.platformatic
    const rows = await entities.skewProtectionPolicy.find({
      where: { applicationId: { eq: applicationId } }
    })
    return rows.length > 0 ? rows[0] : null
  })

  app.decorate('saveSkewPolicy', async (applicationId, overrides) => {
    const { entities } = app.platformatic

    if (overrides.mode !== undefined && overrides.mode !== null && !MODES.includes(overrides.mode)) {
      throw new errors.InvalidVersioningMode(overrides.mode)
    }

    const routingMode = overrides.routingMode
    if (routingMode !== undefined && routingMode !== null) {
      if (!ROUTING_MODES.includes(routingMode)) {
        throw new errors.InvalidRoutingMode(routingMode)
      }
      // Refused here rather than silently coerced: the caller asked for
      // something this infrastructure cannot do, and saying so is more useful
      // than storing a value resolveSkewPolicy would have to override anyway.
      if (routingMode === 'cookie' && !providerSupportsCookieRouting(provider)) {
        throw new errors.RoutingModeNotSupportedByProvider(routingMode, provider)
      }
    }

    const existing = await entities.skewProtectionPolicy.find({
      where: { applicationId: { eq: applicationId } }
    })

    const input = {
      applicationId,
      httpGracePeriodMs: overrides.httpGracePeriodMs ?? null,
      httpMaxAliveMs: overrides.httpMaxAliveMs ?? null,
      workflowGracePeriodMs: overrides.workflowGracePeriodMs ?? null,
      workflowMaxAliveMs: overrides.workflowMaxAliveMs ?? null,
      maxAgeS: overrides.maxAgeS ?? null,
      maxVersions: overrides.maxVersions ?? null,
      cookieName: overrides.cookieName ?? null,
      autoCleanup: overrides.autoCleanup ?? null,
      enabled: overrides.enabled ?? null,
      mode: overrides.mode ?? null,
      requiresApproval: overrides.requiresApproval ?? null,
      routingMode: overrides.routingMode ?? null,
      updatedAt: new Date().toISOString()
    }

    if (existing.length > 0) {
      input.id = existing[0].id
    }

    return entities.skewProtectionPolicy.save({ input })
  })

  app.decorate('resolveSkewPolicy', async (applicationId) => {
    const overrides = await app.getSkewPolicyOverrides(applicationId)

    // Mode is a skew-independent application setting; resolve it from the single
    // source of truth so the skew and non-skew paths never diverge.
    const { mode } = await app.resolveActuationMode(applicationId)
    // Approval is a manage/observe gate: ICC holds the version `staged` and flips
    // the route only on approval. In advise ICC never controls the route, so it
    // cannot enforce approval -- force it off at the single resolution point so
    // the invariant holds for every caller, not just the UI.
    const requiresApproval = mode === 'advise'
      ? false
      : (overrides?.requiresApproval ?? clusterDefaults.requiresApproval)

    // saveSkewPolicy rejects an unsatisfiable cookie override, but a stored value
    // can still become invalid later -- the cluster default changes, or the app
    // moves to a provider whose load balancer cannot set a cookie. Coerce at the
    // single resolution point so every caller sees a mode that can actually work,
    // rather than building a route that silently pins nothing.
    const requestedRoutingMode = overrides?.routingMode ?? clusterDefaults.routingMode
    const routingMode = (requestedRoutingMode === 'cookie' && !cookieRoutingSupported)
      ? 'query'
      : requestedRoutingMode

    return {
      httpGracePeriodMs: overrides?.httpGracePeriodMs ?? clusterDefaults.httpGracePeriodMs,
      httpMaxAliveMs: overrides?.httpMaxAliveMs ?? clusterDefaults.httpMaxAliveMs,
      workflowGracePeriodMs: overrides?.workflowGracePeriodMs ?? clusterDefaults.workflowGracePeriodMs,
      workflowMaxAliveMs: overrides?.workflowMaxAliveMs ?? clusterDefaults.workflowMaxAliveMs,
      maxAgeS: overrides?.maxAgeS ?? clusterDefaults.maxAgeS,
      maxVersions: overrides?.maxVersions ?? clusterDefaults.maxVersions,
      cookieName: overrides?.cookieName ?? clusterDefaults.cookieName,
      autoCleanup: overrides?.autoCleanup ?? clusterDefaults.autoCleanup,
      enabled: overrides?.enabled ?? clusterDefaults.enabled,
      mode,
      requiresApproval,
      routingMode,
      // Whether this infrastructure can pin by cookie at all. Surfaced so the UI
      // can hide an option that would only be rejected on save, and so callers
      // can explain why a stored value was not honoured.
      cookieRoutingSupported
    }
  })
}, {
  name: 'skew-policy',
  dependencies: ['env', 'actuation-policy']
})
