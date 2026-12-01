'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const { forceExpire: forceExpireWorkflow } = require('../lib/expire-policies/workflow')
const { resolveActuation, planStep } = require('../lib/actuation')
const { routeReferencesVersion, routeDefaultsToVersion, routeIsAccepted } = require('../lib/live-route')
const errors = require('./errors')

async function setScalingDisabled (scalerUrl, namespace, controllerName, disabled) {
  const url = `${scalerUrl}/controllers/${encodeURIComponent(namespace)}/${encodeURIComponent(controllerName)}/scaling-disabled`
  const { statusCode, body } = await request(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ disabled })
  })
  if (statusCode !== 200) {
    const error = await body.text()
    throw new Error(`Failed to set scaling disabled: ${error}`)
  }
  return body.json()
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  if (!enabled) return

  const scalerUrl = app.env.PLT_SCALER_URL
  const workflowUrl = app.env.PLT_WORKFLOW_URL

  app.decorate('disableScaling', async (namespace, controllerName) => {
    return setScalingDisabled(scalerUrl, namespace, controllerName, true)
  })

  // Audit an actuation/routing change: record which versions are routable
  // after a rebuild (default active + draining preview rules).
  async function recordRouting (version, result, ctx, reason) {
    if (!app.recordVersionAudit) return
    await app.recordVersionAudit({
      applicationId: version.applicationId,
      versionLabel: result.activeVersion?.versionId ?? version.versionLabel ?? null,
      event: 'routing-update',
      reason,
      detail: {
        active: result.activeVersion?.versionId ?? null,
        draining: (result.drainingVersions || []).map(v => v.versionId),
        staged: (result.stagedVersions || []).map(v => v.versionId)
      }
    }, ctx)
  }

  // Resolve the actuator slots (workload/routing) for an app from its mode.
  async function actuationFor (applicationId) {
    const mode = app.resolveSkewPolicy
      ? (await app.resolveSkewPolicy(applicationId)).mode
      : null
    return resolveActuation(mode)
  }

  // Metadata the Kubernetes provider needs to build the right API path. ECS
  // addresses a service by name and ignores it, so it is empty there rather than
  // claiming the workload is a Deployment.
  function controllerMetadata () {
    return (app.env.PLT_MACHINIST_PROVIDER ?? 'k8s') === 'k8s'
      ? { kind: 'Deployment', apiVersion: 'apps/v1' }
      : {}
  }

  // Whether a live version other than this one still runs on its workload, and
  // which. The teardown of a version is the teardown of its controller and
  // Service, so when another version shares either, that part must stay up:
  // scaling the controller down or deleting the Service would take the live
  // version with it. This is the state an in-place rollout leaves behind (see
  // registerVersion), and the guard every teardown path consults.
  async function workloadSharing (version) {
    const { controller, service } = await app.findLiveWorkloadSharers({
      appLabel: version.appLabel,
      namespace: version.namespace,
      controllerName: version.controllerName,
      serviceName: version.serviceName,
      exceptId: version.id
    })
    return {
      controller: controller.length > 0,
      service: service.length > 0,
      sharedWith: [...new Set([...controller, ...service].map(v => v.versionLabel))]
    }
  }

  const NOT_SHARED = { controller: false, service: false, sharedWith: [] }

  // Plan (do not execute) the workload teardown for an expired/rejected version.
  // Kubernetes retains its existing runnable kubectl hint. ECS returns only
  // structured intent: machinist owns the AWS API reconciliation, and advise
  // mode must neither duplicate it as shell nor mutate the provider. On ECS the
  // controller and service are one resource, so there is no second deletion.
  //
  // A shared part gets a `keep` step instead of its teardown: it carries no
  // command, so nothing applies it, and its description says why. The
  // controller and the Service are decided separately, as in the applied path:
  // a Service only this version used is still deleted under auto-cleanup even
  // when the Deployment stays.
  function workloadTeardownPlan (version, policy, sharing = NOT_SHARED) {
    const k8s = (app.env.PLT_MACHINIST_PROVIDER ?? 'k8s') === 'k8s'
    const kind = k8s ? 'Deployment' : 'Service'
    const steps = []

    if (sharing.controller) {
      steps.push(planStep(kind, 'keep', {
        description: `${version.controllerName} still runs ${sharing.sharedWith.join(', ')}; not scaled down`
      }))
    } else {
      steps.push(planStep(kind, 'scale', {
        ...(k8s
          ? { command: `kubectl -n ${version.namespace} scale deployment/${version.controllerName} --replicas=0` }
          : { manifest: { namespace: version.namespace, name: version.controllerName, replicas: 0 } }),
        description: `scale down ${version.versionLabel}`
      }))
    }

    if (policy.autoCleanup) {
      if (!sharing.controller) {
        steps.push(planStep(kind, 'delete', {
          ...(k8s
            ? { command: `kubectl -n ${version.namespace} delete deployment/${version.controllerName}` }
            : { manifest: { namespace: version.namespace, name: version.controllerName } }),
          description: `delete controller ${version.controllerName}`
        }))
      }

      if (k8s) {
        steps.push(sharing.service
          ? planStep('Service', 'keep', {
            description: `${version.serviceName} still serves ${sharing.sharedWith.join(', ')}; not deleted`
          })
          : planStep('Service', 'delete', {
            command: `kubectl -n ${version.namespace} delete service/${version.serviceName}`,
            description: `delete service ${version.serviceName}`
          }))
      }
    }
    return steps
  }

  // The applied teardown of a version's workload: stop the autoscaler, scale
  // the controller to zero and, with auto-cleanup, delete controller and
  // Service. Shared parts are left alone, and a shared controller also keeps
  // its autoscaler: disabling it would freeze the live version's scaling.
  // Every call is best-effort, as before; the version is already expired.
  async function tearDownWorkload (version, sharing, policy, ctx, what) {
    if (sharing.controller) {
      ctx.logger.warn({
        appLabel: version.appLabel,
        versionLabel: version.versionLabel,
        controllerName: version.controllerName,
        sharedWith: sharing.sharedWith
      }, `${what} version shares its workload with a live version; leaving it running`)
    } else {
      await app.disableScaling(version.namespace, version.controllerName)
        .catch(err => {
          ctx.logger.error({ err }, `failed to disable scaling for ${what} version`)
        })

      const providerMetadata = controllerMetadata()
      await app.machinist.updateControllerReplicas(
        version.namespace,
        version.controllerName,
        0,
        providerMetadata,
        ctx
      ).catch(err => {
        ctx.logger.error({ err }, `failed to scale ${what} deployment to 0`)
      })

      if (policy.autoCleanup) {
        await app.machinist.deleteController(
          version.namespace,
          version.controllerName,
          providerMetadata,
          ctx
        ).catch(err => {
          ctx.logger.error({ err }, `failed to delete ${what} controller`)
        })
      }
    }

    if (policy.autoCleanup) {
      if (sharing.service) {
        ctx.logger.warn({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel,
          serviceName: version.serviceName,
          sharedWith: sharing.sharedWith
        }, `${what} version shares its Service with a live version; leaving it in place`)
      } else {
        await app.machinist.deleteService(version.namespace, version.serviceName, ctx)
          .catch(err => {
            ctx.logger.error({ err }, `failed to delete ${what} Service`)
          })
      }
    }
  }

  // Advise-mode routing plan for the desired state after `versionLabel` goes
  // active: returns structured route advice without mutating anything.
  async function planActivation (version, versionLabel, ctx) {
    if (!app.planHTTPRoute || !app.getDesiredRouting || !version) return []
    const desired = await app.getDesiredRouting(version.appLabel, versionLabel)
    if (!desired.productionVersion) return []
    const step = await app.planHTTPRoute({
      appName: version.appLabel,
      namespace: version.namespace,
      pathPrefix: version.pathPrefix,
      hostname: version.hostname || null,
      productionVersion: desired.productionVersion,
      drainingVersions: desired.drainingVersions,
      stagedVersions: desired.stagedVersions,
      routingGeneration: desired.routingGeneration,
      applicationId: version.applicationId
    }, ctx)
    return step ? [step] : []
  }

  // Read-only actuation plan for a version, chosen by its current state. Returns
  // structured steps for an operator/CI to consume in advise mode (ICC mutates
  // nothing): the mirror of what the deploy flow returns for an existing version.
  //   draining / pending-expire -> expire plan (rebuild route without it + teardown workload)
  //   pending-apply / staged     -> activate plan (route it as the default backend)
  app.decorate('planVersionActuation', async (applicationId, versionLabel, ctx) => {
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: { applicationId: { eq: applicationId }, versionLabel: { eq: versionLabel } }
    })
    if (rows.length === 0) return null
    const version = rows[0]

    if (version.status === 'draining' || version.status === 'pending-expire') {
      const policy = await app.resolveSkewPolicy(applicationId)
      const steps = []
      const actives = await entities.versionRegistry.find({
        where: { applicationId: { eq: applicationId }, status: { eq: 'active' } }
      })
      const activeLabel = actives[0]?.versionLabel
      if (app.planHTTPRoute && app.getDesiredRouting && activeLabel) {
        const desired = await app.getDesiredRouting(version.appLabel, activeLabel)
        // The route after expiry keeps the current active as default and drops
        // this version's cookie/preview pins.
        const drainingVersions = (desired.drainingVersions || []).filter(v => v.versionId !== versionLabel)
        // Same rule as the applied path: the plan must describe the route as
        // the ACTIVE version is served, not as the departing one was.
        const planRouting = await app.getActiveRouting?.(version.appLabel)
        const routeStep = await app.planHTTPRoute({
          appName: version.appLabel,
          namespace: planRouting?.namespace ?? version.namespace,
          pathPrefix: planRouting?.pathPrefix ?? version.pathPrefix,
          hostname: planRouting?.hostname ?? null,
          productionVersion: desired.productionVersion,
          drainingVersions,
          stagedVersions: desired.stagedVersions,
          routingGeneration: desired.routingGeneration,
          applicationId
        }, ctx)
        if (routeStep) steps.push(routeStep)
      }
      steps.push(...workloadTeardownPlan(version, policy, await workloadSharing(version)))
      return { intent: 'expire', steps }
    }

    if (version.status === 'pending-apply' || version.status === 'staged') {
      const steps = await planActivation(version, versionLabel, ctx)
      return { intent: 'activate', steps }
    }

    return { intent: 'none', steps: [] }
  })

  // Teardown confirm (advise mode): the mirror of confirmPendingApply. A draining
  // version becomes `expired` once ICC observes the customer removed its workload
  // (no pods registered for it). ICC actuates nothing here; it only reflects that
  // the external actor applied the teardown, exactly as it confirms activation.
  app.decorate('confirmTeardown', async (version, ctx) => {
    let podsGone = false
    try {
      const machines = await app.machinist.getMachines(version.namespace, {
        'app.kubernetes.io/name': version.appLabel,
        'plt.dev/version': version.versionLabel
      }, ctx)
      const list = Array.isArray(machines) ? machines : (machines?.machines || [])
      podsGone = list.length === 0
    } catch (err) {
      ctx.logger.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
        'teardown check: failed to read pods')
      return { confirmed: false }
    }
    if (!podsGone) return { confirmed: false }
    ctx.reason = ctx.reason || 'teardown-observed'
    const result = await app.expireVersion(version.appLabel, version.versionLabel, ctx)
    return { confirmed: !!result.expired, ...result }
  })

  /**
   * Orchestrates the full cleanup flow for expiring a draining version:
   * 1. Mark the version as expired in the DB
   * 2. Rebuild the HTTPRoute without the expired version
   * 3. Disable autoscaler for the expired Deployment
   * 4. Scale the expired version's K8s Deployment to 0 replicas
   * 5. (Optional) Delete the K8s Deployment and Service if auto-cleanup is enabled
   *
   * @param {object} version - version_registry row
   * @param {object} ctx - Fastify request context with logger
   * @returns {{ expired: boolean, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('expireAndCleanup', async (version, ctx) => {
    const { routing } = await actuationFor(version.applicationId)
    const advise = routing === 'plan'

    // Advise mode: ICC actuates nothing. Record intent (-> pending-expire) and
    // hand back a teardown plan. If nothing in the live gateway route references
    // the version there is nothing to observe, so expire immediately; otherwise
    // stay pending-expire until confirmTeardown observes the workload removed.
    if (advise) {
      const advisePolicy = await app.resolveSkewPolicy(version.applicationId)
      const routed = await versionIsRouted(version, ctx)
      const marked = await app.markPendingExpire(version.appLabel, version.versionLabel, ctx)
      if (!marked.pendingExpire) return { expired: false, pendingExpire: false, plan: [] }

      // Stop ICC's own autoscaler from reviving the version while it is torn down.
      // ICC mutates nothing in the customer's cluster in advise, but the scaler is
      // ICC's own controller: left enabled it re-scales the Deployment back to
      // min replicas, so the customer's scale-to-zero (the teardown ICC waits to
      // observe) never sticks and the version is stuck pending-expire. Manage-mode
      // expireAndCleanup disables scaling for the same reason.
      //
      // Not on a shared controller: that would freeze the live version's scaling,
      // and the plan asks for no teardown of it anyway.
      const sharing = await workloadSharing(version)
      if (!sharing.controller) {
        await app.disableScaling(version.namespace, version.controllerName).catch((err) => {
          ctx.logger.error({ err, versionLabel: version.versionLabel }, 'advise expire: failed to disable scaling')
        })
      }

      if (!routed) {
        ctx.reason = ctx.reason || 'no-route'
        const result = await app.expireVersion(version.appLabel, version.versionLabel, ctx)
        return { ...result, pendingExpire: false, plan: workloadTeardownPlan(version, advisePolicy, sharing) }
      }

      const actuation = await app.planVersionActuation(version.applicationId, version.versionLabel, ctx)
      return { expired: false, pendingExpire: true, plan: actuation?.steps ?? [] }
    }

    // For workflow-policy apps, notify the app to force-cancel active runs.
    if (version.expirePolicy === 'workflow') {
      await forceExpireWorkflow(version, { log: ctx.logger, workflowUrl })
    }

    // A version with Durable Objects is never expired by the checker before its
    // pods drained: reaching here with them undrained is the manual, forced
    // path, recorded with what the last drain left (see durable-objects.js).
    if (version.status === 'draining' && app.recordDurableObjectsForcedExpiry) {
      // The row as it is now: the caller can hold it from before the drain which completed
      const [current] = await app.platformatic.entities.versionRegistry.find({ where: { id: { eq: version.id } }, limit: 1 })

      if (current && !app.durableObjectsDrained(current) && await app.deploymentHasDurableObjects(current.deploymentId, ctx)) {
        await app.recordDurableObjectsForcedExpiry(current, ctx)
      }
    }

    // Two-phase, so a failure is retryable. `pending-expire` is the documented
    // funnel into `expired` -- intent recorded, teardown not yet done -- and the
    // draining checker already polls it. Recording the intent BEFORE expiring is
    // what makes the difference: `expired -> pending-expire` is not a legal
    // transition, so a version that reaches `expired` with its teardown
    // unfinished can never be picked up again.
    //
    // A version in `pending-expire` is neither draining nor staged, so it drops
    // out of the rebuilt route automatically.
    // A version that is not in an expirable state (an active one, say) must fail
    // gracefully rather than throw: the checker sweeps whatever it finds, and
    // expireVersion used to absorb this.
    const pending = await app.markPendingExpire(version.appLabel, version.versionLabel, ctx)
      .catch((err) => {
        if (err.code === 'PLT_CONTROL_PLANE_ILLEGAL_VERSION_TRANSITION') {
          ctx.logger.warn({
            appLabel: version.appLabel,
            versionLabel: version.versionLabel,
            status: version.status
          }, 'version is not in an expirable state; skipping cleanup')
          return { pendingExpire: false }
        }
        throw err
      })
    if (!pending.pendingExpire) return { expired: false, ...pending }

    const result = { ...pending, activeVersion: pending.activeVersion, drainingVersions: pending.drainingVersions, stagedVersions: pending.stagedVersions }

    let routingFailed = null

    // Rebuild the provider's live route without the expiring version.
    if (app.applyHTTPRoute && result.activeVersion) {
      // Routing metadata comes from the ACTIVE version, not the one being
      // removed: they can disagree (an old path-based version expiring while a
      // new hostname-based one serves), and the departing version's shape would
      // clobber the live route.
      const routing = await app.getActiveRouting?.(version.appLabel)
      await app.applyHTTPRoute({
        appName: version.appLabel,
        namespace: routing?.namespace ?? version.namespace,
        pathPrefix: routing?.pathPrefix ?? version.pathPrefix,
        hostname: routing?.hostname ?? null,
        productionVersion: result.activeVersion,
        routingGeneration: result.routingGeneration,
        drainingVersions: result.drainingVersions,
        stagedVersions: result.stagedVersions,
        applicationId: version.applicationId
      }, ctx).catch(err => {
        routingFailed = err
        ctx.logger.error({ err }, 'failed to update HTTPRoute after expiring version')
      })
      if (!routingFailed) await recordRouting(version, result, ctx, 'expire')
    }

    // The backend must never be removed while a rule still points at it. On
    // Kubernetes that leaves a Service with no endpoints; on ECS the ALB has no
    // fall-through at all and answers 503 for every pinned request. If the route
    // could not be rebuilt, leave the workload running and serving.
    //
    // The version has not reached `expired` -- it is still in `pending-expire`,
    // which the draining checker polls and retries in apply mode, so a transient
    // routing failure recovers on the next sweep.
    if (routingFailed) {
      ctx.logger.error({
        appLabel: version.appLabel,
        versionLabel: version.versionLabel,
        controllerName: version.controllerName
      }, 'route rebuild failed; leaving the version pending-expire with its backend up, to be retried')
      return { expired: false, pendingExpire: true, teardownSkipped: true, routingError: routingFailed.message, ...pending }
    }

    // The route no longer references it, so it is safe to expire and tear down.
    const expired = await app.expireVersion(version.appLabel, version.versionLabel, ctx)
    if (!expired.expired) return expired
    // The result was built from the first phase, which says the version is
    // pending: it is expired now, and a client must not take it for an intent
    // still waiting to be applied, as in advise mode.
    Object.assign(result, expired, { pendingExpire: false })

    // The version is expired and unrouted; its workload goes unless a live
    // version still runs on it. Read after expiring, so the version itself no
    // longer counts as a sharer of its own workload.
    const sharing = await workloadSharing(version)
    const policy = await app.resolveSkewPolicy(version.applicationId)
    await tearDownWorkload(version, sharing, policy, ctx, 'expired')
    if (sharing.controller || sharing.service) result.workloadShared = true

    return result
  })

  // Is `version` referenced anywhere in the live gateway route (default rule OR a
  // draining/staged preview rule)? Decides whether an advise-mode expire has a
  // route to unwind. A never-routed version (a pending-apply/staged one the
  // customer abandons before applying its route) has nothing to observe, so ICC
  // can expire it immediately. On a read failure, assume routed so ICC waits for
  // an explicit teardown rather than expiring prematurely.
  async function versionIsRouted (version, ctx) {
    try {
      const route = await app.machinist.getHTTPRoute(version.namespace, version.appLabel, ctx)
      return routeReferencesVersion(route, version)
    } catch (err) {
      ctx.logger.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
        'expire: failed to read live route; assuming routed')
      return true
    }
  }

  // Does the live routing serve `version` as the default backend?
  //
  // Delegated to lib/live-route.js because the answer differs by provider shape,
  // and because the previous inline version excluded only rules with a `headers`
  // match. In query mode the pinning rules match on `queryParams` and carry no
  // headers, so the first pinning rule was mistaken for the default rule.
  function routeServesVersion (route, version) {
    return routeDefaultsToVersion(route, version)
  }

  // Has the routing actually been programmed? Delegated to lib/live-route.js,
  // because the answer lives in different places per provider: an HTTPRoute
  // status condition on Kubernetes, and the mere existence of the rules on the
  // listener for a route plan, which is read back live and has no status.
  function routeAccepted (route) {
    return routeIsAccepted(route)
  }

  /**
   * Confirm a pending activation. In advise mode ICC observes that the external
   * actor made the workload and provider-specific route live. In observe/manage
   * ICC waits for a ready instance and retries applying the route itself. The
   * state transition remains in confirmActivation and this check is polled every
   * PLT_SKEW_CONFIRM_INTERVAL_MS until the required signals are live.
   */
  app.decorate('confirmPendingApply', async (version, ctx) => {
    // Advise waits until the external actor's instances and route are live.
    // Observe/manage owns the route, so it waits for a ready instance before
    // applying the cutover to avoid routing to an unready backend.
    const policy = app.resolveSkewPolicy ? await app.resolveSkewPolicy(version.applicationId) : null
    const isAdvise = resolveActuation(policy?.mode).routing !== 'apply'

    let podsReady = false
    try {
      // Image-derived versions have no plt.dev/version label; use the instance
      // label (controllerName), which every instance of the workload carries.
      const labels = isAdvise
        ? { 'app.kubernetes.io/name': version.appLabel, 'plt.dev/version': version.versionLabel }
        : { 'app.kubernetes.io/instance': version.controllerName }
      const machines = await app.machinist.getMachines(version.namespace, labels, ctx)
      const list = Array.isArray(machines) ? machines : (machines?.machines || [])
      podsReady = isAdvise ? list.length > 0 : list.some(m => m.ready)
    } catch (err) {
      ctx.logger.error({ err }, 'confirm: failed to read pods')
    }

    let routeReady = true
    if (isAdvise) {
      routeReady = false
      try {
        const route = await app.machinist.getHTTPRoute(version.namespace, version.appLabel, ctx)
        routeReady = routeServesVersion(route, version) && routeAccepted(route)
      } catch (err) {
        ctx.logger.error({ err }, 'confirm: failed to read live HTTPRoute')
      }
    }

    if (!podsReady || !routeReady) {
      ctx.logger.info({
        appLabel: version.appLabel, versionLabel: version.versionLabel, podsReady, routeReady
      }, 'confirm: version not yet live')
      return { confirmed: false, podsReady, routeReady }
    }

    // Route first, confirm second. See applyRouteForPendingActivation.
    if (!isAdvise && !(await applyRouteForPendingActivation(version, ctx))) {
      return { confirmed: false, podsReady, routeReady, routingApplied: false }
    }

    const result = await app.confirmActivation(version.appLabel, version.versionLabel, ctx)
    if (result.confirmed && !isAdvise) await recordRouting(version, result, ctx, 'activate')
    return { ...result, podsReady, routeReady }
  })

  // Finish a promote/approve that deliberately stopped at pending-apply.
  //
  // The version is routed first and only then confirmed active, so a routing
  // failure leaves it in pending-apply where the checker retries it, instead of
  // active with a route that never took. Advise mode stops here and returns a
  // plan; nothing is actuated.
  async function activateOnceRouted (result, appLabel, versionLabel, flag, ctx) {
    if (!result.version) return result

    const { routing } = await actuationFor(result.version.applicationId)
    if (routing !== 'apply') {
      return { ...result, plan: await planActivation(result.version, versionLabel, ctx) }
    }

    if (!(await applyRouteForPendingActivation(result.version, ctx))) {
      // Surfaced rather than swallowed: promote and approve are user-initiated,
      // and the version stays pending-apply for the checker either way.
      throw new errors.FailedToApplyHTTPRoute(
        `route for "${versionLabel}" could not be applied; the version remains pending-apply`
      )
    }

    const confirmed = await app.confirmActivation(appLabel, versionLabel, ctx)
    if (confirmed.confirmed) await recordRouting(result.version, confirmed, ctx, 'activate')
    return { ...confirmed, [flag]: true, pendingApply: false, version: result.version }
  }

  // The route the application should have once `version` is the active one,
  // applied while the version is still pending-apply.
  //
  // Ordering matters: confirming first would make the version active even when
  // the route could not be rebuilt, and `active` has no funnel back, so the
  // checker would never look at it again. Applying first means a failure leaves
  // it pending-apply and the next poll retries.
  async function applyRouteForPendingActivation (version, ctx) {
    if (!app.applyHTTPRoute || !app.getDesiredRouting) return true

    const desired = await app.getDesiredRouting(version.appLabel, version.versionLabel)
    if (!desired.productionVersion) return true

    try {
      await app.applyHTTPRoute({
        appName: version.appLabel,
        namespace: version.namespace,
        pathPrefix: version.pathPrefix,
        hostname: version.hostname || null,
        productionVersion: desired.productionVersion,
        drainingVersions: desired.drainingVersions,
        stagedVersions: desired.stagedVersions,
        routingGeneration: desired.routingGeneration,
        applicationId: version.applicationId
      }, ctx)
      return true
    } catch (err) {
      ctx.logger.error({
        err,
        appLabel: version.appLabel,
        versionLabel: version.versionLabel
      }, 'confirm: route could not be applied; leaving the version pending-apply to retry')
      return false
    }
  }

  /**
   * Promote a version to active and rebuild the gateway route so it serves. In
   * advise mode the version stays pending-apply and a plan is returned instead
   * of mutating the route.
   */
  app.decorate('promoteAndApply', async (appLabel, versionLabel, ctx) => {
    const result = await app.promoteVersion(appLabel, versionLabel, ctx, { deferUntilRouted: true })
    return activateOnceRouted(result, appLabel, versionLabel, 'promoted', ctx)
  })

  /**
   * Approve a staged version (gated promote) and rebuild the gateway route. In
   * advise mode the version stays pending-apply and a plan is returned.
   */
  app.decorate('approveAndApply', async (appLabel, versionLabel, ctx) => {
    const result = await app.approveVersion(appLabel, versionLabel, ctx, { deferUntilRouted: true })
    return activateOnceRouted(result, appLabel, versionLabel, 'approved', ctx)
  })

  /**
   * Reject a staged version and tear its deployment down. The staged version was
   * reachable by the x-deployment-id preview rule, so the HTTPRoute is rebuilt
   * without it (when an active version exists to anchor the default rule).
   */
  app.decorate('rejectAndCleanup', async (appLabel, versionLabel, ctx) => {
    // Two-phase, for the same reason as expireAndCleanup: `staged -> expired` in
    // one step leaves a version that is already `expired` but still running and
    // still reachable by its preview rule if the route removal fails, and
    // `expired -> pending-expire` is not a legal transition, so nothing can pick
    // it up again. Recording the intent first keeps it in the funnel the
    // draining checker polls.
    //
    // The reason is carried explicitly so the audit trail still says the version
    // was rejected rather than merely expiring.
    const rejectCtx = { ...ctx, reason: ctx.reason ?? 'rejected' }

    // Only a staged version can be rejected. This has to be checked here rather
    // than left to the transition table: markPendingExpire legally accepts
    // `staged`, `pending-apply` AND `draining`, so entering the funnel first
    // would let the reject endpoint retire a draining version and report it
    // rejected. Retries do not re-enter here -- the draining checker completes a
    // stranded pending-expire version through expireAndCleanup -- so this stays
    // a strict staged-only gate, exactly as rejectVersion used to enforce.
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } }
    })
    if (rows.length === 0) {
      ctx.logger.warn({ appLabel, versionLabel }, 'version not found')
      return { rejected: false, version: null }
    }
    if (rows[0].status !== 'staged') {
      throw new errors.VersionNotStaged(versionLabel, rows[0].status)
    }

    const pending = await app.markPendingExpire(appLabel, versionLabel, rejectCtx)
    if (!pending.pendingExpire) return { rejected: false, version: null, ...pending }

    const version = pending.version
    if (!version) return { rejected: false, version: null, ...pending }

    let routingFailed = null
    const result = { ...pending, version }

    // Advise mode: the rejection is recorded, but dropping the preview rule and
    // tearing the deployment down are returned as a plan for an external actor.
    const { routing } = await actuationFor(version.applicationId)
    if (routing === 'plan') {
      const plan = []
      if (app.planHTTPRoute && result.activeVersion) {
        // Same rule as the applied path: the plan must describe the route as
        // the ACTIVE version is served, not as the departing one was.
        const planRouting = await app.getActiveRouting?.(version.appLabel)
        const routeStep = await app.planHTTPRoute({
          appName: version.appLabel,
          namespace: planRouting?.namespace ?? version.namespace,
          pathPrefix: planRouting?.pathPrefix ?? version.pathPrefix,
          hostname: planRouting?.hostname ?? null,
          productionVersion: result.activeVersion,
          routingGeneration: result.routingGeneration,
          drainingVersions: result.drainingVersions,
          stagedVersions: result.stagedVersions,
          applicationId: version.applicationId
        }, ctx)
        if (routeStep) plan.push(routeStep)
      }
      const advisePolicy = await app.resolveSkewPolicy(version.applicationId)
      plan.push(...workloadTeardownPlan(version, advisePolicy, await workloadSharing(version)))
      // Not rejected: in advise mode ICC records the intent and hands back a
      // plan, so the version sits in `pending-expire` until an external actor
      // applies it. Both flags are explicit because `rejected` is a required
      // response field -- leaving it undefined fails serialization -- and
      // because a client otherwise cannot tell a deferred rejection from a
      // refused one.
      return { ...result, rejected: false, pendingExpire: true, plan }
    }

    // Drop the rejected version's preview rule from the gateway route.
    if (app.applyHTTPRoute && result.activeVersion) {
      // Routing metadata comes from the ACTIVE version, not the one being
      // removed: they can disagree (an old path-based version being rejected while a
      // new hostname-based one serves), and the departing version's shape would
      // clobber the live route.
      const routing = await app.getActiveRouting?.(version.appLabel)
      await app.applyHTTPRoute({
        appName: version.appLabel,
        namespace: routing?.namespace ?? version.namespace,
        pathPrefix: routing?.pathPrefix ?? version.pathPrefix,
        hostname: routing?.hostname ?? null,
        productionVersion: result.activeVersion,
        routingGeneration: result.routingGeneration,
        drainingVersions: result.drainingVersions,
        stagedVersions: result.stagedVersions,
        applicationId: version.applicationId
      }, ctx).catch(err => {
        routingFailed = err
        ctx.logger.error({ err }, 'failed to update HTTPRoute after rejecting version')
      })
      if (!routingFailed) await recordRouting(version, result, ctx, 'reject')
    }

    // Same invariant as the expire path: never remove a backend a rule still
    // points at. A rejected version is reachable by its preview rule, so tearing
    // it down while that rule survives turns previews into 503s.
    if (routingFailed) {
      ctx.logger.error({
        appLabel: version.appLabel,
        versionLabel: version.versionLabel,
        controllerName: version.controllerName
      }, 'route rebuild failed; leaving the rejected version pending-expire with its backend up, to be retried')
      return { rejected: false, pendingExpire: true, teardownSkipped: true, routingError: routingFailed.message, ...pending }
    }

    // The preview rule is gone, so the version can be rejected and torn down.
    const rejected = await app.rejectVersion(appLabel, versionLabel, rejectCtx)
    if (!rejected.rejected) return rejected
    // As in the expire path: the version is rejected, not pending any more.
    Object.assign(result, rejected, { pendingExpire: false })

    const sharing = await workloadSharing(version)
    const policy = await app.resolveSkewPolicy(version.applicationId)
    await tearDownWorkload(version, sharing, policy, ctx, 'rejected')
    if (sharing.controller || sharing.service) result.workloadShared = true

    return result
  })

  /**
   * Disable transition: when an app flips enabled -> disabled, force-
   * expire its draining versions and tear them down so no orphaned draining
   * states or stale routing rules remain. The current active version keeps
   * serving (single active backend).
   */
  app.decorate('applyVersioningDisable', async (applicationId, ctx) => {
    const { entities } = app.platformatic
    const draining = await entities.versionRegistry.find({
      where: {
        applicationId: { eq: applicationId },
        status: { eq: 'draining' }
      }
    })

    const expired = []
    for (const version of draining) {
      const result = await app.expireAndCleanup(version, ctx).catch(err => {
        ctx.logger.error({ err, versionLabel: version.versionLabel },
          'failed to expire draining version during disable transition')
        return { expired: false }
      })
      if (result.expired) expired.push(version.versionLabel)
    }

    ctx.logger.info({ applicationId, expired }, 'applied versioning disable transition')
    return { expired }
  })

  // Rebuild an application's route after its skew routing mode changed. The mode
  // is read when the route is built, so without this the new setting would not
  // reach the gateway until the next deploy or leader election.
  //
  // Only meaningful in modes where ICC actuates routing; in advise it plans and
  // never applies, so the next requested plan simply reflects the new mode.
  app.decorate('applyRoutingModeChange', async (applicationId, ctx) => {
    if (!app.applyHTTPRoute || !app.getActiveRouting || !app.getDesiredRouting) return { rebuilt: false }

    const { mode } = await app.resolveSkewPolicy(applicationId)
    if (resolveActuation(mode).routing !== 'apply') return { rebuilt: false }

    const { entities } = app.platformatic
    const actives = await entities.versionRegistry.find({
      where: { applicationId: { eq: applicationId }, status: { eq: 'active' } }
    })
    const active = actives[0]
    if (!active) return { rebuilt: false }

    // Routing metadata always comes from the active version, never from an
    // arbitrary row -- see getActiveRouting.
    const routing = await app.getActiveRouting(active.appLabel)
    const desired = await app.getDesiredRouting(active.appLabel, active.versionLabel)
    if (!desired.productionVersion) return { rebuilt: false }

    await app.applyHTTPRoute({
      appName: active.appLabel,
      namespace: routing?.namespace ?? active.namespace,
      pathPrefix: routing?.pathPrefix ?? active.pathPrefix,
      hostname: routing?.hostname ?? null,
      productionVersion: desired.productionVersion,
      drainingVersions: desired.drainingVersions,
      stagedVersions: desired.stagedVersions,
      routingGeneration: desired.routingGeneration,
      applicationId
    }, ctx)

    ctx.logger.info({ applicationId, appLabel: active.appLabel }, 'rebuilt route after routing mode change')
    return { rebuilt: true }
  })
}, {
  name: 'version-cleanup',
  dependencies: ['env', 'version-registry', 'gateway', 'machinist', 'skew-policy']
})
