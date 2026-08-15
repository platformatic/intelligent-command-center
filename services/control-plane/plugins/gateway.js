'use strict'

const fp = require('fastify-plugin')
const { renderHTTPRoute } = require('../lib/httproute-builder')
const { buildRoutePlan } = require('../lib/route-plan')
const { planStep } = require('../lib/actuation')
const errors = require('./errors')

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  if (!enabled) return

  // Which routing dialect this provider speaks. Kubernetes consumes a rendered
  // HTTPRoute; everything else takes the neutral route plan and renders it
  // itself, because ALB rules need infrastructure ARNs ICC does not hold (D3).
  // Mirrors the env schema's own default. An unset value must not be read as
  // "not Kubernetes", or a missing variable would silently switch the routing
  // dialect on a working cluster.
  const provider = app.env.PLT_MACHINIST_PROVIDER ?? 'k8s'
  const usesGatewayAPI = provider === 'k8s'

  let gateway = null

  /**
   * Discovers the Gateway resource in the given namespace via Machinist.
   * Caches the result per namespace. For now, picks the first Gateway found.
   */
  async function discoverGateway (namespace, ctx) {
    if (gateway && gateway.namespace === namespace) return gateway

    const gateways = await app.machinist.listGateways(namespace, ctx)
    if (gateways.length === 0) {
      ctx.logger.warn({ namespace }, 'no Gateway found in namespace')
      return null
    }

    gateway = {
      name: gateways[0].metadata.name,
      namespace,
      // Provider-specific detail the renderer may need. On ECS this carries the
      // listener ARN; on Kubernetes there is none and it stays undefined.
      ...(gateways[0].providerMetadata || {})
    }

    ctx.logger.info({
      gatewayName: gateway.name, namespace
    }, 'discovered Gateway')

    return gateway
  }

  /**
   * Builds and applies an HTTPRoute for an application.
   *
   * @param {object} opts
   * @param {string} opts.appName - app.kubernetes.io/name label value
   * @param {string} opts.namespace - K8s namespace
   * @param {string} opts.pathPrefix - path prefix for HTTPRoute rules
   * @param {string} [opts.hostname] - optional hostname for the HTTPRoute
   * @param {object} opts.productionVersion - { versionId, serviceName, port, queryCapable }
   * @param {Array}  opts.drainingVersions - [{ versionId, serviceName, port, queryCapable }]
   * @param {Array}  [opts.stagedVersions] - [{ versionId, serviceName, port, queryCapable }] reachable by the pinning cookie/query param or the preview header (no default route)
   * @param {object} ctx - Fastify request context with logger
   */
  // Build the desired HTTPRoute for an app without applying it. Gateway
  // discovery is a read, so it is safe in advise mode. Returns null when no
  // Gateway exists in the namespace.
  async function buildRoute (opts, ctx) {
    const gw = await discoverGateway(opts.namespace, ctx)
    if (!gw) return null

    let cookieMaxAge = app.env.PLT_SKEW_COOKIE_MAX_AGE
    let cookieName
    // Falls back to the cluster default only when there is no application to
    // resolve a policy for (an internal rebuild without an applicationId).
    // resolveSkewPolicy already merges the per-app override over the cluster
    // default and coerces a mode this provider cannot honour.
    let routingMode = app.env.PLT_SKEW_DEFAULT_ROUTING_MODE
    if (opts.applicationId && app.resolveSkewPolicy) {
      const policy = await app.resolveSkewPolicy(opts.applicationId)
      cookieMaxAge = policy.maxAgeS
      cookieName = policy.cookieName
      routingMode = policy.routingMode
    }
    const drainingVersions = opts.drainingVersions || []
    const stagedVersions = opts.stagedVersions || []

    // Query mode has no cookie to fall back to, so a version that was not built
    // with its own id as PLT_DEPLOYMENT_ID gets no pinning rule and is simply
    // unprotected. That is the correct route to emit -- a query rule would never
    // match -- but it is invisible in the manifest, so say so here. Usually it
    // means the cluster was switched to query mode before the builds were ready.
    if (routingMode === 'query') {
      const unpinnable = [...drainingVersions, ...stagedVersions]
        .filter(v => !v.queryCapable)
        .map(v => v.versionId)

      if (unpinnable.length > 0) {
        ctx.logger.warn({
          appName: opts.appName,
          versions: unpinnable
        }, 'routing mode is query but these versions were not built with their own deployment id; they get no pinning rule and fall through to the active version')
      }
    }

    const plan = buildRoutePlan({
      appName: opts.appName,
      namespace: opts.namespace,
      pathPrefix: opts.pathPrefix,
      hostname: opts.hostname || null,
      productionVersion: opts.productionVersion,
      drainingVersions,
      stagedVersions,
      cookieMaxAge,
      cookieName,
      routingMode
    })

    // D4: an ALB has no path-rewrite action, so a path-routed app would receive
    // its external prefix unstripped. Refuse here rather than emitting rules
    // that build cleanly and then 404 every request.
    if (!usesGatewayAPI && !plan.hostname) {
      throw new errors.PathRoutingNotSupportedByProvider(opts.appName, provider)
    }

    // Stamped on every plan this function produces, applied and advised alike.
    // An unstamped plan cannot be ordered against anything: against a fresh
    // listener it creates unstamped rules that no later plan can be checked
    // against, and against a stamped one it is refused outright.
    //
    // The generation is the ordering that counts. It comes from the same read as
    // the versions (getDesiredRouting / getVersionState), so it describes the
    // snapshot this plan was built from rather than the moment it was sent -- the
    // distinction a wall clock cannot make, and the reason a plan built from old
    // state could previously win by being emitted late.
    //
    // emittedAt rides along for logs and for ordering plans built before the
    // generation existed. It is never the primary comparison.
    return {
      plan: { ...plan, generation: opts.routingGeneration ?? null, emittedAt: Date.now() },
      gateway: gw
    }
  }

  // Serialize ICC-initiated route applies with every version transition for this
  // application across ICC replicas. ICC keeps its PostgreSQL transaction and
  // advisory lock open while it calls Machinist; Machinist does not participate
  // in that transaction. The generation is checked after acquiring the same
  // lock transitions use. An apply that acquires the lock first completes before
  // the transition commits; an apply that arrives after the transition is
  // rejected when its generation no longer matches.
  async function applyCurrentRoute (opts, apply) {
    if (!Number.isFinite(opts.routingGeneration)) return apply()

    const { db, sql } = app.platformatic
    return db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${opts.appName}))`)
      const rows = await tx.query(sql`
        SELECT generation AS "routingGeneration"
        FROM routing_generations
        WHERE app_label = ${opts.appName}
      `)
      const raw = rows?.[0]?.routingGeneration
      const current = raw === null || raw === undefined ? null : Number(raw)
      if (current !== opts.routingGeneration) {
        throw new errors.RoutingGenerationChanged(
          opts.appName,
          String(opts.routingGeneration),
          current === null ? 'absent' : String(current)
        )
      }
      return apply()
    })
  }

  // Named for the Kubernetes object it applies on the provider that has one.
  // It is the routing actuator on every provider: on ECS it applies the same
  // plan as ALB listener rules.
  app.decorate('applyHTTPRoute', async (opts, ctx) => {
    const built = await buildRoute(opts, ctx)

    // Throws rather than returning null. Callers act on routing having been
    // applied -- expiry tears the backend down, activation confirms the version
    // -- so a silent no-op here becomes a backend removed while its route still
    // points at it, or a version active with no route at all. An empty discovery
    // result also cannot be told apart from a transient failure to read it.
    //
    // planHTTPRoute still returns null: planning actuates nothing.
    if (!built) {
      throw new errors.NoGatewayAvailable(opts.namespace, opts.appName)
    }

    const { plan, gateway: gw } = built

    if (!usesGatewayAPI) {
      ctx.logger.info({
        appName: plan.appName,
        namespace: opts.namespace,
        rulesCount: plan.rules.length,
        provider
      }, 'applying route plan')

      return applyCurrentRoute(opts, () => app.machinist.applyRoutePlan(opts.namespace, plan, ctx))
    }

    const httpRoute = renderHTTPRoute(plan, gw)

    ctx.logger.info({
      routeName: httpRoute.metadata.name,
      namespace: opts.namespace,
      rulesCount: httpRoute.spec.rules.length
    }, 'applying HTTPRoute')

    const applied = await applyCurrentRoute(opts, () => app.machinist.applyHTTPRoute(
      opts.namespace,
      httpRoute,
      ctx
    ))

    return applied
  })

  // Advise-mode routing actuator: compute the desired route and return it as a
  // structured plan step instead of applying it.
  app.decorate('planHTTPRoute', async (opts, ctx) => {
    const built = await buildRoute(opts, ctx)
    if (!built) return null

    const { plan, gateway: gw } = built
    const description = opts.productionVersion
      ? `route default traffic to ${opts.productionVersion.versionId}`
      : 'apply gateway route'

    // Providers without a single declarative route object carry the neutral plan
    // as their manifest. Advise mode does not duplicate the provider's AWS
    // reconciler or emit shell: an external actor consumes the structured intent.
    if (!usesGatewayAPI) {
      return planStep('RoutePlan', 'apply', {
        manifest: plan,
        description
      })
    }

    const httpRoute = renderHTTPRoute(plan, gw)

    return planStep('HTTPRoute', 'apply', {
      manifest: httpRoute,
      command: `kubectl apply -n ${opts.namespace} -f - # HTTPRoute/${httpRoute.metadata.name}`,
      description
    })
  })

  app.decorate('deleteHTTPRoute', async (appName, namespace, ctx) => {
    const routeName = appName

    ctx.logger.info({
      routeName, namespace
    }, 'deleting HTTPRoute')

    await app.machinist.deleteHTTPRoute(namespace, routeName, ctx)
  })
}, {
  name: 'gateway',
  dependencies: ['env', 'machinist', 'skew-policy']
})
