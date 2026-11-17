'use strict'

const fp = require('fastify-plugin')
const errors = require('./errors')
const { resolveActuation } = require('../lib/actuation')
const { toVersionRef } = require('../lib/version-ref')

// Version lifecycle states.
const STATES = {
  STAGED: 'staged',
  PENDING_APPLY: 'pending-apply',
  ACTIVE: 'active',
  DRAINING: 'draining',
  PENDING_EXPIRE: 'pending-expire',
  EXPIRED: 'expired'
}

// Legal transitions of the version state machine. `pending-apply` is the single
// funnel into `active`; `pending-expire` is its mirror, the single funnel into
// `expired`. ICC normally completes both synchronously in observe/manage, but
// leaves them pending when readiness, routing or teardown must be retried. In
// advise they remain pending while ICC observes the external actor apply the
// plan.
const TRANSITIONS = {
  staged: ['pending-apply', 'pending-expire', 'expired'], // approve / mark latest, abandon, reject
  'pending-apply': ['active', 'pending-expire'], // confirmed live, or abandoned
  active: ['draining'], // superseded by a new active (not expired directly -- see EXPIRABLE)
  draining: ['pending-apply', 'pending-expire', 'expired'], // promote / rollback, expire
  'pending-expire': ['expired', 'pending-apply'], // teardown observed, or redeploy
  expired: ['pending-apply'] // redeploy / reactivate
}

function isLegalTransition (from, to) {
  return (TRANSITIONS[from] || []).includes(to)
}

function assertTransition (from, to) {
  if (!isLegalTransition(from, to)) {
    throw new errors.IllegalVersionTransition(from, to)
  }
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION

  // Record a lifecycle audit entry if the audit plugin is loaded. The
  // actor is resolved from ctx (request user or explicit ctx.actor for jobs).
  async function audit (record, ctx, tx) {
    if (app.recordVersionAudit) await app.recordVersionAudit(record, ctx, tx)
  }

  // Whether ICC deployment `candidateId` was created before `currentId`. False
  // when either is unknown: no evidence of staleness means the registration
  // is taken at face value, as it was before this check existed.
  async function deploymentPredates (candidateId, currentId, tx) {
    const { entities } = app.platformatic
    const rows = await entities.deployment.find({
      where: { id: { in: [candidateId, currentId] } },
      fields: ['id', 'createdAt'],
      tx
    })
    const candidate = rows.find(d => d.id === candidateId)
    const current = rows.find(d => d.id === currentId)
    if (!candidate?.createdAt || !current?.createdAt) return false
    return new Date(candidate.createdAt).getTime() < new Date(current.createdAt).getTime()
  }

  /**
   * A pod with a new image registering on the workload of a live version: keep
   * that version and refresh what the new image changed. The build id is
   * overwritten rather than backfilled, because the assets now carry the new
   * one; a mismatch with the label makes the version not query-pinnable, which
   * is the truth for a workload one Service serves. The ICC deployment id
   * follows the newest rollout so the version points at the running image.
   *
   * Only forward, though. Rollouts overlap: while C replaces B, a B pod can
   * still register, and it must not move the version back to B. A pod's ICC
   * deployment is created when its image is first seen, so a registering pod
   * whose deployment predates the recorded one is a straggler of an earlier
   * rollout. A genuine rollback creates a fresh deployment and moves forward.
   */
  async function adoptInPlace (live, opts, ctx, tx) {
    const { entities } = app.platformatic
    const before = { buildDeploymentId: live.buildDeploymentId ?? null, deploymentId: live.deploymentId ?? null }
    const deploymentId = opts.deploymentId ?? live.deploymentId ?? null

    // A new image shows as a new ICC deployment, whatever build id it carries:
    // CI can bake the same id into two images. But ICC deployments are keyed by
    // the image reference, so a re-pushed mutable tag keeps the deployment; a
    // different baked id is then the only sign of the new image. Anything else
    // is a replica, whose image carries the build id already recorded, so it
    // only fills in a missing one for a version registered before pods
    // reported it.
    const reported = opts.buildDeploymentId ?? null
    const newDeployment = deploymentId !== before.deploymentId
    const newBuild = reported !== null && before.buildDeploymentId !== null &&
      reported !== before.buildDeploymentId
    const newImage = newDeployment || newBuild

    // A pod of an earlier rollout must not move the version back. A changed
    // deployment is ordered by creation time. Under a reused tag there is no
    // such order, so a report of the version's own label, after the record
    // moved away from it, is taken as the original image still registering:
    // adoption never brings the version back to pinnable. A genuine rollback to
    // that image under the same tag stays unpinnable, which is the truth for a
    // workload one Service serves.
    const lateOriginal = !newDeployment && newBuild && reported === live.versionLabel
    const stale = lateOriginal || (newDeployment && before.deploymentId && deploymentId
      ? await deploymentPredates(deploymentId, before.deploymentId, tx)
      : false)
    if (stale) {
      ctx.logger.info({
        appLabel: live.appLabel,
        versionLabel: live.versionLabel,
        deploymentId,
        currentDeploymentId: before.deploymentId,
        buildDeploymentId: reported,
        currentBuildDeploymentId: before.buildDeploymentId
      }, 'pod of an earlier rollout registered on an in-place workload; keeping the newer image')
    }

    const after = {
      buildDeploymentId: newImage ? reported : (before.buildDeploymentId ?? reported),
      deploymentId
    }

    if (!newImage && after.buildDeploymentId !== before.buildDeploymentId) {
      await entities.versionRegistry.save({
        input: { id: live.id, buildDeploymentId: after.buildDeploymentId },
        tx
      })
    }

    if (newImage && !stale) {
      await entities.versionRegistry.save({
        input: {
          id: live.id,
          buildDeploymentId: after.buildDeploymentId,
          deploymentId: after.deploymentId,
          serviceName: opts.serviceName ?? live.serviceName,
          servicePort: opts.servicePort ?? live.servicePort
        },
        tx
      })

      await audit({
        applicationId: live.applicationId,
        versionLabel: live.versionLabel,
        event: 'registered',
        fromState: live.status,
        toState: live.status,
        reason: 'in-place-rollout',
        detail: { controllerName: live.controllerName, before, after }
      }, ctx, tx)

      ctx.logger.warn({
        appLabel: live.appLabel,
        versionLabel: live.versionLabel,
        controllerName: live.controllerName,
        buildDeploymentId: after.buildDeploymentId
      }, 'workload rolled in place to a new image; keeping its version, which skew protection cannot pin')

      // The new image is a new deployment for its Durable Objects: the active version takes a new approval generation,
      // so that the pods of the new image apply their classes and are promoted (see durable-objects.js). The pods of
      // the previous image keep theirs, and drain when the rollout stops them.
      if (live.status === STATES.ACTIVE) {
        const approvalGeneration = await bumpApprovalGeneration(live.appLabel, tx)
        await entities.versionRegistry.save({ input: { id: live.id, approvalGeneration }, tx })
        defer(ctx, async () => { await app.deliverDurableObjectsPromotion?.(live.id, afterCommit(ctx)) })
      }

      defer(ctx, () => app.emitUpdate('icc', {
        topic: 'ui-updates/deployments',
        type: 'version-status-changed',
        data: { applicationId: live.applicationId }
      }))
    }

    return {
      isNew: false,
      inPlace: true,
      versionLabel: live.versionLabel,
      targetStatus: live.status,
      ...(await getVersionState(live.appLabel, tx))
    }
  }

  /**
   * Funnels a version into `active` through the `pending-apply` state and
   * demotes whatever was active before it. This is the single chokepoint that
   * makes a version routable; registration, promote, approve, and redeploy all
   * go through it so the single-active invariant and the lifecycle transitions
   * are enforced in one place.
   *
   * The version row must currently be in a state that can legally reach
   * `pending-apply` (staged, draining, expired) or already be `pending-apply`.
   * In observe/manage mode actuation is synchronous, so `pending-apply` is
   * transient and we confirm `active` immediately.
   *
   * @param {object} version - the version_registry row to activate
   * @param {object} ctx - request context with logger
   * @param {object} tx - active transaction
   * @param {object} [extra] - field updates to apply while funneling (used when
   *   redeploying an expired version: deploymentId, controllerName, ...)
   * @param {object} [activation] - audit descriptor { event, fromState, reason }
   *   for the activation itself (the demote/maxVersions audits are emitted here).
   */
  async function funnelToActive (version, ctx, tx, extra = {}, activation = null, opts = {}) {
    const { entities } = app.platformatic

    // Resolve the actuation mode once (reused for maxVersions below). In advise
    // mode the gateway/workload actuators only plan, so ICC must not flip the
    // version to active until an external actor applies the plan (observed later
    // via confirmActivation). The version lingers in pending-apply and the
    // current active keeps serving. observe/manage actuate synchronously, so
    // pending-apply is transient and we confirm active immediately.
    const policy = app.resolveSkewPolicy ? await app.resolveSkewPolicy(version.applicationId, tx) : null
    const { routing } = resolveActuation(policy?.mode)
    // Stop at pending-apply when the route must not flip yet: advise mode (nothing
    // actuated) or observe/manage with the new pods not Ready (flipping would 500
    // until the Service has endpoints). opts.confirm (the checker) forces through.
    // `deferUntilRouted` is the third reason to stop here: the caller intends to
    // apply the route itself and confirm afterwards. Reaching `active` before the
    // route exists leaves the version serving nothing, and `active` has no funnel
    // back -- only `pending-apply` is polled -- so nothing would ever retry it.
    //
    // All three only while skew protection is on. Disabled, ICC owns no route to
    // flip and no caller applies one (the gateway and httproute-reconciler plugins
    // both bail on the flag), so there is no cutover to defer. It would also never
    // resolve: pending-apply-checker is gated off as well.
    const deferred = enabled && !opts.confirm &&
      (routing !== 'apply' || opts.ready === false || opts.deferUntilRouted === true)
    const deferReason = routing !== 'apply'
      ? 'advise-plan'
      : (opts.ready === false ? 'awaiting-readiness' : 'awaiting-route')

    // staged|draining|expired -> pending-apply (record intent). A row inserted
    // straight as pending-apply skips this write.
    if (version.status !== STATES.PENDING_APPLY) {
      assertTransition(version.status, STATES.PENDING_APPLY)
      version = await entities.versionRegistry.save({
        input: { id: version.id, status: STATES.PENDING_APPLY, ...extra },
        tx
      })
    } else if (Object.keys(extra).length > 0) {
      version = await entities.versionRegistry.save({
        input: { id: version.id, ...extra },
        tx
      })
    }

    // Deferred: keep the current active serving; the checker flips this version
    // active once its side is live (external route for advise, readiness for observe).
    if (deferred) {
      if (activation) {
        await audit({
          applicationId: version.applicationId,
          versionLabel: version.versionLabel,
          event: activation.event,
          fromState: activation.fromState ?? null,
          toState: STATES.PENDING_APPLY,
          reason: activation.reason ?? deferReason
        }, ctx, tx)
      }
      if (app.sendVersionRegistryActivity && ctx.req?.activities) {
        defer(ctx, () => app.sendVersionRegistryActivity(version.applicationId, version.versionLabel, 'pending-apply', ctx))
      }
      ctx.logger.info({
        appLabel: version.appLabel,
        versionLabel: version.versionLabel,
        reason: deferReason
      }, deferReason === 'awaiting-readiness'
        ? 'version is pending-apply — awaiting pod readiness before route cutover'
        : deferReason === 'awaiting-route'
          ? 'version is pending-apply — awaiting its route before activation'
          : 'version is pending-apply — advise mode, awaiting external apply')
      defer(ctx, () => app.emitUpdate('icc', {
        topic: 'ui-updates/deployments',
        type: 'version-status-changed',
        data: { applicationId: version.applicationId }
      }))
      return { activated: false }
    }

    // pending-apply -> active (confirmed live).
    assertTransition(STATES.PENDING_APPLY, STATES.ACTIVE)
    await entities.versionRegistry.save({
      input: { id: version.id, status: STATES.ACTIVE, drainedAt: null, expiredAt: null },
      tx
    })

    // The version takes the next approval generation of the application: the
    // pods with Durable Objects apply their classes under it, and are promoted
    // once they did (see durable-objects.js). Assigned to every version, since
    // whether its pods run Durable Objects is known only once they report
    // their state. The counter follows commit order, like the routing
    // generation, since it is bumped under the application lock.
    const approvalGeneration = await bumpApprovalGeneration(version.appLabel, tx)
    await entities.versionRegistry.save({
      input: { id: version.id, approvalGeneration, overdueAt: null, drainStatus: null },
      tx
    })
    defer(ctx, async () => { await app.deliverDurableObjectsPromotion?.(version.id, afterCommit(ctx)) })

    if (app.sendVersionRegistryActivity && ctx.req?.activities) {
      defer(ctx, () => app.sendVersionRegistryActivity(version.applicationId, version.versionLabel, 'active', ctx))
    }

    ctx.logger.info({
      appLabel: version.appLabel,
      versionLabel: version.versionLabel
    }, 'version is active')

    if (activation) {
      await audit({
        applicationId: version.applicationId,
        versionLabel: version.versionLabel,
        event: activation.event,
        fromState: activation.fromState ?? null,
        toState: STATES.ACTIVE,
        reason: activation.reason ?? null
      }, ctx, tx)
    }

    // Demote every other active version for this app to draining.
    const otherActive = await entities.versionRegistry.find({
      where: {
        appLabel: { eq: version.appLabel },
        versionLabel: { neq: version.versionLabel },
        status: { eq: STATES.ACTIVE }
      },
      tx
    })

    for (const v of otherActive) {
      assertTransition(STATES.ACTIVE, STATES.DRAINING)
      await entities.versionRegistry.save({
        input: { id: v.id, status: STATES.DRAINING, drainedAt: new Date().toISOString() },
        tx
      })
      if (app.sendVersionRegistryActivity && ctx.req?.activities) {
        defer(ctx, () => app.sendVersionRegistryActivity(v.applicationId, v.versionLabel, 'draining', ctx))
      }
      await audit({
        applicationId: v.applicationId,
        versionLabel: v.versionLabel,
        event: 'drained',
        fromState: STATES.ACTIVE,
        toState: STATES.DRAINING,
        reason: 'superseded'
      }, ctx, tx)
      ctx.logger.info({
        appLabel: version.appLabel,
        versionLabel: v.versionLabel
      }, 'marked version as draining')
      // Its Durable Objects, if any, start moving to the new version now
      defer(ctx, async () => { await app.startDurableObjectsDrain?.(v.id, afterCommit(ctx)) })
    }

    defer(ctx, () => app.emitUpdate('icc', {
      topic: 'ui-updates/deployments',
      type: 'version-status-changed',
      data: { applicationId: version.applicationId }
    }))

    // Enforce maxVersions: auto-expire oldest draining versions over the limit.
    if (policy && policy.maxVersions !== null) {
      const allDraining = await entities.versionRegistry.find({
        where: {
          appLabel: { eq: version.appLabel },
          status: { eq: STATES.DRAINING }
        },
        tx
      })

      if (allDraining.length > policy.maxVersions) {
        allDraining.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        const excess = allDraining.length - policy.maxVersions
        for (let i = 0; i < excess; i++) {
          assertTransition(STATES.DRAINING, STATES.EXPIRED)
          await entities.versionRegistry.save({
            input: { id: allDraining[i].id, status: STATES.EXPIRED, expiredAt: new Date().toISOString() },
            tx
          })
          await entities.deployment.save({
            input: { id: allDraining[i].deploymentId, status: 'stopped' },
            tx
          })
          await audit({
            applicationId: allDraining[i].applicationId,
            versionLabel: allDraining[i].versionLabel,
            event: 'expired',
            fromState: STATES.DRAINING,
            toState: STATES.EXPIRED,
            reason: 'maxVersions',
            actor: { type: 'system', name: 'version-registry' }
          }, ctx, tx)
          ctx.logger.info({
            appLabel: version.appLabel,
            versionLabel: allDraining[i].versionLabel
          }, 'auto-expired draining version — maxVersions exceeded')
        }
      }
    }

    return { activated: true }
  }

  // Collapse to a single active version when per-app versioning is disabled:
  // expire every draining version so the app behaves like a non-versioned
  // single-backend deploy. draining -> expired is legal.
  async function collapseToSingleActive (appLabel, ctx, tx) {
    const { entities } = app.platformatic
    const draining = await entities.versionRegistry.find({
      where: { appLabel: { eq: appLabel }, status: { eq: STATES.DRAINING } },
      tx
    })
    for (const v of draining) {
      assertTransition(STATES.DRAINING, STATES.EXPIRED)
      await entities.versionRegistry.save({
        input: { id: v.id, status: STATES.EXPIRED, expiredAt: new Date().toISOString() },
        tx
      })
      await entities.deployment.save({
        input: { id: v.deploymentId, status: 'stopped' },
        tx
      })
      await audit({
        applicationId: v.applicationId,
        versionLabel: v.versionLabel,
        event: 'expired',
        fromState: STATES.DRAINING,
        toState: STATES.EXPIRED,
        reason: 'versioning-disabled'
      }, ctx, tx)
      ctx.logger.info({
        appLabel, versionLabel: v.versionLabel
      }, 'versioning disabled — collapsed draining version to expired')
    }
  }

  /**
   * Registers a version in the version registry and manages lifecycle transitions.
   *
   * - If the app requires approval (resolved config), the version is inserted as
   *   `staged` and the current active version is left untouched. Promotion
   *   happens only on explicit approve.
   * - Otherwise the version is inserted as `pending-apply` and funneled to
   *   `active`, demoting any previous active to `draining`.
   * - If the version already exists as `expired`, it is redeployed (funneled
   *   back to active). Any other existing status is a no-op.
   * - Serialized per app label via pg_advisory_xact_lock so concurrent
   *   registrations for the same app cannot both end up active.
   *
   * @param {object} opts
   * @param {string} opts.applicationId
   * @param {string} opts.deploymentId
   * @param {string} opts.appLabel - app.kubernetes.io/name label value
   * @param {string} opts.versionLabel - plt.dev/version label value
   * @param {string} opts.controllerName - owning K8s Deployment name
   * @param {string} opts.serviceName - K8s Service name
   * @param {number} opts.servicePort - K8s Service port
   * @param {string} opts.namespace - K8s namespace
   * @param {string} opts.pathPrefix - path prefix for routing
   * @param {string|null} opts.hostname - optional hostname for routing
   * @param {string} [opts.expirePolicy] - expire policy ('http-traffic' or 'workflow')
   * @param {string|null} [opts.buildDeploymentId] - the id the pod's assets were BUILT with; equal to versionLabel means the version can be pinned by query string
   * @param {boolean} [opts.autoVersioned] - the label was derived (baked id or image digest), not declared by a plt.dev/version label; only then may the pod join a live version already on its workload
   * @param {boolean} [opts.inPlace] - the caller already resolved versionLabel from the workload's live version; refresh that version instead of treating the pod as a plain replica
   * @param {object} ctx - Fastify request context with logger
   * @returns {{ isNew: boolean, staged?: boolean, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('registerVersion', async (opts, ctx) => {
    const { entities, db, sql } = app.platformatic

    const register = async (tx) => {
      // Acquire a per-app advisory lock so concurrent registrations for the
      // same app are serialized. When sharing the instance transaction, the
      // generation lock is acquired first, then this application lock.
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${opts.appLabel}))`)

      // Policy changes use the same lock. Resolve only after acquiring it so a
      // registration cannot commit after a newer policy while still applying the
      // old approval/versioning decision.
      const policy = app.resolveSkewPolicy
        ? await app.resolveSkewPolicy(opts.applicationId, tx)
        : null
      // Without skew there is no gateway to route through, so there is nothing
      // to drain: keep only records history for superseded versions.
      const versioningEnabled = enabled ? (policy?.enabled ?? true) : false
      const requiresApproval = versioningEnabled && (policy?.requiresApproval ?? false)

      await bumpRoutingGeneration(opts.appLabel, tx)

      const existing = await entities.versionRegistry.find({
        where: {
          appLabel: { eq: opts.appLabel },
          versionLabel: { eq: opts.versionLabel }
        },
        tx
      })

      // At most one live (non-expired) version per label (partial unique index);
      // expired rows are history and may repeat a label.
      let prevLive = existing.find(v => v.status !== STATES.EXPIRED)
      const prevExpired = existing.find(v => v.status === STATES.EXPIRED)

      if (prevLive && !opts.autoVersioned) {
        if (prevLive.controllerName !== opts.controllerName ||
          prevLive.namespace !== opts.namespace ||
          (prevLive.deploymentId && prevLive.deploymentId !== opts.deploymentId)) {
          throw new errors.VersionDeploymentMismatch(opts.versionLabel, opts.appLabel)
        }
        // An advise plan may reserve the label before its first pod exists.
        if (!prevLive.deploymentId) {
          prevLive = await entities.versionRegistry.save({
            input: { id: prevLive.id, deploymentId: opts.deploymentId },
            tx
          })
        }
      }

      // Confirm an advise version: skew off records it as pending-apply at deploy
      // time (no workload yet); a real pod is now registering, so flip it active.
      // With skew on this is the pending-apply-checker's job (it also verifies the
      // live route), so leave it alone.
      if (prevLive && prevLive.status === STATES.PENDING_APPLY && !enabled) {
        const { activated } = await funnelToActive(prevLive, ctx, tx, {
          deploymentId: opts.deploymentId,
          controllerName: opts.controllerName,
          serviceName: opts.serviceName,
          servicePort: opts.servicePort
        }, { event: 'confirmed', fromState: STATES.PENDING_APPLY })

        if (!versioningEnabled) await collapseToSingleActive(opts.appLabel, ctx, tx)

        ctx.logger.info({
          appLabel: opts.appLabel,
          versionLabel: opts.versionLabel
        }, 'confirmed advise version active on pod registration')

        return {
          isNew: false,
          pendingApply: !activated,
          targetStatus: activated ? STATES.ACTIVE : STATES.PENDING_APPLY,
          ...(await getVersionState(opts.appLabel, tx))
        }
      }

      if (prevLive) {
        // A pod of an undeclared version on the workload this version runs on:
        // a replica, or a new image rolled into the same Deployment, possibly
        // built with the same baked id. adoptInPlace tells them apart by the
        // image's ICC deployment and records only a real rollout. The label is
        // not unique per namespace, so a same-named Deployment elsewhere is not
        // this workload and falls through to the plain replica path.
        const sameWorkload = prevLive.controllerName === opts.controllerName &&
          prevLive.namespace === opts.namespace
        if (opts.inPlace || (opts.autoVersioned && sameWorkload)) {
          return adoptInPlace(prevLive, opts, ctx, tx)
        }

        // Backfill the build id for a version registered before the pod started
        // reporting it (an ICC upgrade, or a pod that predates the field). Only
        // fills a null: the first pod of a version is authoritative, and later
        // pods of the same version carry the same image.
        if (opts.buildDeploymentId && !prevLive.buildDeploymentId) {
          await entities.versionRegistry.save({
            input: { id: prevLive.id, buildDeploymentId: opts.buildDeploymentId },
            tx
          })
        }

        ctx.logger.debug({
          appLabel: opts.appLabel,
          versionLabel: opts.versionLabel,
          status: prevLive.status
        }, 'version already registered')

        // A pod of a version that already exists: a second replica, or one that
        // restarted. The status is reported so the caller does not mistake it
        // for a cutover candidate -- a second replica of a `staged` version, or
        // a restarted `draining` pod, must not pull production traffic over.
        return {
          isNew: false,
          targetStatus: prevLive.status,
          ...(await getVersionState(opts.appLabel, tx))
        }
      }

      // An in-place rollout: nothing declared this version (no plt.dev/version
      // label), and its workload already carries a live version. The deployer
      // rolled one Deployment to a new image rather than creating one per
      // version, so the new image joins the existing version instead of
      // superseding it. A second version here would be pinned to the same
      // Service as the first, protecting nothing, and expiring it later would
      // scale the shared Deployment -- and the running app -- to zero.
      //
      // Under the same lock as everything else in here, so it cannot race the
      // expiry of the version it joins. A declared label is not folded: it is
      // the operator's statement and stays a version of its own, with the
      // teardown guard in version-cleanup keeping the shared workload up.
      if (opts.autoVersioned && opts.controllerName) {
        const { controller: sharers } = await app.findLiveWorkloadSharers({
          appLabel: opts.appLabel,
          namespace: opts.namespace,
          controllerName: opts.controllerName
        }, tx)
        if (sharers.length > 0) {
          const live = sharers.find(v => v.status === STATES.ACTIVE) ?? sharers[0]
          return adoptInPlace(live, opts, ctx, tx)
        }
      }

      // An explicitly declared label identifies one rollout for its lifetime.
      // A late pod from an expired rollout must not make it active again.
      if (prevExpired) {
        if (!opts.autoVersioned) {
          throw new errors.VersionLabelExpired(opts.versionLabel, opts.appLabel)
        }

        const { activated } = await funnelToActive(prevExpired, ctx, tx, {
          deploymentId: opts.deploymentId,
          controllerName: opts.controllerName,
          serviceName: opts.serviceName,
          servicePort: opts.servicePort
        }, { event: 'registered', fromState: STATES.EXPIRED, reason: 'redeploy' },
        { ready: opts.ready, deferUntilRouted: opts.deferUntilRouted })

        if (!versioningEnabled) await collapseToSingleActive(opts.appLabel, ctx, tx)

        ctx.logger.info({
          appLabel: opts.appLabel,
          versionLabel: opts.versionLabel
        }, 're-activated expired version')

        return {
          isNew: false,
          pendingApply: !activated,
          targetStatus: activated ? STATES.ACTIVE : STATES.PENDING_APPLY,
          ...(await getVersionState(opts.appLabel, tx))
        }
      }

      const insertInput = {
        applicationId: opts.applicationId,
        deploymentId: opts.deploymentId,
        appLabel: opts.appLabel,
        versionLabel: opts.versionLabel,
        controllerName: opts.controllerName,
        serviceName: opts.serviceName,
        servicePort: opts.servicePort,
        namespace: opts.namespace,
        pathPrefix: opts.pathPrefix,
        hostname: opts.hostname,
        expirePolicy: opts.expirePolicy || 'http-traffic',
        buildDeploymentId: opts.buildDeploymentId ?? null
      }

      // Approval required: register as staged and leave the current active
      // version serving. The staged version is reachable only via the
      // x-deployment-id preview rule until it is approved.
      if (requiresApproval) {
        await entities.versionRegistry.save({
          input: { ...insertInput, status: STATES.STAGED },
          tx
        })

        if (app.sendVersionRegistryActivity && ctx.req?.activities) {
          defer(ctx, () => app.sendVersionRegistryActivity(opts.applicationId, opts.versionLabel, 'staged', ctx))
        }

        await audit({
          applicationId: opts.applicationId,
          versionLabel: opts.versionLabel,
          event: 'staged',
          fromState: null,
          toState: STATES.STAGED,
          reason: 'requires-approval'
        }, ctx, tx)

        ctx.logger.info({
          appLabel: opts.appLabel,
          versionLabel: opts.versionLabel
        }, 'registered new version as staged — awaiting approval')

        defer(ctx, () => app.emitUpdate('icc', {
          topic: 'ui-updates/deployments',
          type: 'version-status-changed',
          data: { applicationId: opts.applicationId }
        }))

        return {
          isNew: true,
          staged: true,
          targetStatus: STATES.STAGED,
          ...(await getVersionState(opts.appLabel, tx))
        }
      }

      // No approval: funnel toward active through pending-apply. In advise mode
      // the funnel stops at pending-apply (the new version is not yet live).
      const inserted = await entities.versionRegistry.save({
        input: { ...insertInput, status: STATES.PENDING_APPLY },
        tx
      })

      const { activated } = await funnelToActive(
        inserted, ctx, tx, {}, { event: 'registered', fromState: null },
        { ready: opts.ready, deferUntilRouted: opts.deferUntilRouted }
      )

      if (!versioningEnabled) await collapseToSingleActive(opts.appLabel, ctx, tx)

      ctx.logger.info({
        appLabel: opts.appLabel,
        versionLabel: opts.versionLabel,
        activated
      }, activated ? 'registered new version as active' : 'registered new version as pending-apply')

      return {
        isNew: true,
        pendingApply: !activated,
        targetStatus: activated ? STATES.ACTIVE : STATES.PENDING_APPLY,
        ...(await getVersionState(opts.appLabel, tx))
      }
    }
    const result = ctx?.tx ? await register(ctx.tx) : await db.tx(register)
    if (!ctx?.tx) await flushDeferred(ctx)
    return result
  })

  app.decorate('flushVersionNotifications', flushDeferred)

  // Record (or refresh) an advise-mode version at deploy time, before any
  // workload exists. It carries the plan so the dashboard can show it, and sits
  // at pending-apply until a pod registers (registerVersion confirms it, skew
  // off) or the pending-apply-checker confirms it (skew on). Skew-independent.
  app.decorate('recordAdviseVersion', async (opts, ctx) => {
    const { entities, db, sql } = app.platformatic
    const result = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${opts.appLabel}))`)
      await bumpRoutingGeneration(opts.appLabel, tx)

      // Upsert onto any live (non-expired) row for this label; the partial unique
      // index allows at most one, so a repeated advise deploy refreshes its plan.
      const existing = await entities.versionRegistry.find({
        where: { appLabel: { eq: opts.appLabel }, versionLabel: { eq: opts.versionLabel } },
        tx
      })
      const live = existing.find(v => v.status !== STATES.EXPIRED)

      const input = {
        applicationId: opts.applicationId,
        deploymentId: opts.deploymentId ?? null,
        appLabel: opts.appLabel,
        versionLabel: opts.versionLabel,
        controllerName: opts.controllerName,
        serviceName: opts.serviceName,
        servicePort: opts.servicePort,
        namespace: opts.namespace,
        pathPrefix: opts.pathPrefix,
        hostname: opts.hostname ?? null,
        expirePolicy: opts.expirePolicy || 'http-traffic',
        status: STATES.PENDING_APPLY,
        mode: 'advise',
        // Wrap the step array in an object: the pg driver serializes a bare
        // top-level array as a PG array literal (not JSON), but an object maps to
        // jsonb correctly (same as version_audit.detail). Read back as plan.steps.
        plan: opts.plan ? { steps: opts.plan } : null
      }
      if (live) input.id = live.id

      const saved = await entities.versionRegistry.save({ input, tx })

      defer(ctx, () => app.emitUpdate('icc', {
        topic: 'ui-updates/deployments',
        type: 'version-status-changed',
        data: { applicationId: opts.applicationId }
      }))

      return saved
    })
    await flushDeferred(ctx)
    return result
  })

  /**
   * Approve a staged version: a gated promote. Flips the staged version
   * to active, demoting the previous active to draining. Only `staged` versions
   * can be approved.
   *
   * @param {string} appLabel
   * @param {string} versionLabel
   * @param {object} ctx
   * @returns {{ approved: boolean, version: object|null, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('approveVersion', async (appLabel, versionLabel, ctx, opts = {}) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic

    const result = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)
      await bumpRoutingGeneration(appLabel, tx)

      const rows = await entities.versionRegistry.find({
        where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } },
        tx
      })

      if (rows.length === 0) {
        return { approved: false, version: null, ...(await getVersionState(appLabel, tx)) }
      }

      const version = rows[0]
      if (version.status !== STATES.STAGED) {
        throw new errors.VersionNotStaged(versionLabel, version.status)
      }

      const { activated } = await funnelToActive(version, ctx, tx, {}, { event: 'approved', fromState: STATES.STAGED }, opts)
      ctx.logger.info({ appLabel, versionLabel, activated }, 'approved staged version')

      return { approved: true, pendingApply: !activated, version, ...(await getVersionState(appLabel, tx)) }
    })
    await flushDeferred(ctx)
    return result
  })

  /**
   * Promote a version to active ("mark as latest"). Works for `staged`
   * and `draining` versions; both still have running pods. Promoting an
   * `expired` version is refused in observe mode (it needs re-provisioning;
   * redeploy instead). Promoting the current active is a no-op.
   *
   * @param {string} appLabel
   * @param {string} versionLabel
   * @param {object} ctx
   * @returns {{ promoted: boolean, version: object|null, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('promoteVersion', async (appLabel, versionLabel, ctx, opts = {}) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic

    const result = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)
      await bumpRoutingGeneration(appLabel, tx)

      const rows = await entities.versionRegistry.find({
        where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } },
        tx
      })

      if (rows.length === 0) {
        return { promoted: false, version: null, ...(await getVersionState(appLabel, tx)) }
      }

      const version = rows[0]

      if (version.status === STATES.ACTIVE) {
        return { promoted: false, version, ...(await getVersionState(appLabel, tx)) }
      }

      if (version.status === STATES.EXPIRED) {
        throw new errors.VersionCannotPromote(
          versionLabel, version.status,
          'expired versions must be redeployed to be promoted in observe mode'
        )
      }

      if (version.status === STATES.PENDING_APPLY) {
        throw new errors.VersionCannotPromote(versionLabel, version.status, 'version is mid-apply')
      }

      // staged or draining
      const { activated } = await funnelToActive(version, ctx, tx, {}, { event: 'promoted', fromState: version.status }, opts)
      ctx.logger.info({ appLabel, versionLabel, activated }, 'promoted version toward active')

      return { promoted: true, pendingApply: !activated, version, ...(await getVersionState(appLabel, tx)) }
    })
    await flushDeferred(ctx)
    return result
  })

  /**
   * Reject a staged version: staged -> expired, and stop its
   * deployment. Only `staged` versions can be rejected.
   *
   * @param {string} appLabel
   * @param {string} versionLabel
   * @param {object} ctx
   * @returns {{ rejected: boolean, version: object|null, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('rejectVersion', async (appLabel, versionLabel, ctx) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic

    // Read, validate, bump and write all inside the locked transaction. Validating
    // first and locking afterwards is not enough: reject could read `staged`, wait
    // while approve makes the version active, then take the lock and write
    // `expired`, walking straight past the state machine it just checked.
    const version = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)

      const rows = await entities.versionRegistry.find({
        where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } },
        tx
      })
      if (rows.length === 0) return null

      const current = rows[0]
      // `pending-expire` is accepted as well as `staged` because rejection is a
      // two-phase operation: the intent is recorded first so that a failure to
      // remove the version's route leaves it retryable rather than stranded in
      // `expired`. See rejectAndCleanup.
      if (current.status !== STATES.STAGED && current.status !== STATES.PENDING_EXPIRE) {
        throw new errors.VersionNotStaged(versionLabel, current.status)
      }
      assertTransition(current.status, STATES.EXPIRED)

      await bumpRoutingGeneration(appLabel, tx)
      await entities.versionRegistry.save({
        input: { id: current.id, status: STATES.EXPIRED, expiredAt: new Date().toISOString() },
        tx
      })
      await entities.deployment.save({
        input: { id: current.deploymentId, status: 'stopped' },
        tx
      })
      return current
    })

    if (!version) {
      return { rejected: false, version: null, ...(await getVersionState(appLabel)) }
    }
    const fromStatus = version.status

    if (app.sendVersionRegistryActivity && ctx.req?.activities) {
      await app.sendVersionRegistryActivity(version.applicationId, versionLabel, 'expired', ctx)
        .catch((err) => ctx.logger.error({ err }, 'Failed to send version registry activity'))
    }

    await audit({
      applicationId: version.applicationId,
      versionLabel,
      event: 'rejected',
      fromState: fromStatus,
      toState: STATES.EXPIRED,
      reason: 'manual'
    }, ctx)

    ctx.logger.info({ appLabel, versionLabel }, 'rejected staged version')

    await app.emitUpdate('icc', {
      topic: 'ui-updates/deployments',
      type: 'version-status-changed',
      data: { applicationId: version.applicationId }
    }).catch((err) => ctx.logger.error({ err }, 'Failed to send notification to ui'))

    return { rejected: true, version, ...(await getVersionState(appLabel)) }
  })

  /**
   * Expires a draining version. Only versions with status `draining` can be expired.
   *
   * @param {string} appLabel - app.kubernetes.io/name label value
   * @param {string} versionLabel - plt.dev/version label value
   * @param {object} ctx - Fastify request context with logger
   * @returns {{ expired: boolean, activeVersion: object|null, drainingVersions: Array }}
   */
  app.decorate('expireVersion', async (appLabel, versionLabel, ctx) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic

    // Read, validate, bump and write under one lock. See rejectVersion for why
    // validating outside it is not enough.
    const version = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)

      const versions = await entities.versionRegistry.find({
        where: {
          appLabel: { eq: appLabel },
          versionLabel: { eq: versionLabel }
        },
        tx
      })
      if (versions.length === 0) {
        ctx.logger.warn({ appLabel, versionLabel }, 'version not found')
        return null
      }

      const current = versions[0]

      // A version reaches `expired` from `draining` (manage/observe actuate the
      // teardown directly) or from `pending-expire` (advise, once ICC observes the
      // external actor tore the workload down).
      if (current.status !== STATES.DRAINING && current.status !== STATES.PENDING_EXPIRE) {
        ctx.logger.warn({
          appLabel, versionLabel, status: current.status
        }, 'only draining or pending-expire versions can be expired')
        return null
      }

      assertTransition(current.status, STATES.EXPIRED)
      await bumpRoutingGeneration(appLabel, tx)
      await entities.versionRegistry.save({
        input: { id: current.id, status: STATES.EXPIRED, expiredAt: new Date().toISOString() },
        tx
      })
      return current
    })

    if (!version) {
      return { expired: false, ...(await getVersionState(appLabel)) }
    }
    const fromState = version.status
    await entities.deployment.save({
      input: { id: version.deploymentId, status: 'stopped' }
    })

    if (app.sendVersionRegistryActivity && ctx.req?.activities) {
      await app.sendVersionRegistryActivity(version.applicationId, versionLabel, 'expired', ctx)
        .catch((err) => ctx.logger.error({ err }, 'Failed to send version registry activity'))
    }

    // Reason/actor flow in from the caller via ctx (e.g. the draining-checker
    // sets ctx.actor + ctx.reason); manual route expiry leaves the default.
    await audit({
      applicationId: version.applicationId,
      versionLabel,
      event: 'expired',
      fromState,
      toState: STATES.EXPIRED,
      reason: ctx.reason ?? 'manual'
    }, ctx)

    ctx.logger.info({ appLabel, versionLabel }, 'expired version')

    await app.emitUpdate('icc', {
      topic: 'ui-updates/deployments',
      type: 'version-status-changed',
      data: { applicationId: version.applicationId }
    }).catch((err) => ctx.logger.error({ err }, 'Failed to send notification to ui'))

    return { expired: true, ...(await getVersionState(appLabel)) }
  })

  /**
   * Record intent to expire a version (advise mode): move it to `pending-expire`
   * without touching the cluster. The mirror of funneling into `pending-apply` on
   * the activate side. From here ICC either expires immediately (nothing routes
   * to it, so there is nothing to observe) or waits to observe the external actor
   * tear the workload down (confirmTeardown). Legal from staged / pending-apply /
   * active / draining. Idempotent: a version already pending-expire is untouched.
   */
  app.decorate('markPendingExpire', async (appLabel, versionLabel, ctx) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic
    const outcome = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)

      const versions = await entities.versionRegistry.find({
        where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } },
        tx
      })
      if (versions.length === 0) return { kind: 'missing' }

      const version = versions[0]
      if (version.status === STATES.PENDING_EXPIRE) {
        return { kind: 'unchanged', version }
      }

      assertTransition(version.status, STATES.PENDING_EXPIRE)
      await bumpRoutingGeneration(appLabel, tx)
      const saved = await entities.versionRegistry.save({
        input: { id: version.id, status: STATES.PENDING_EXPIRE, drainedAt: version.drainedAt ?? new Date().toISOString() },
        tx
      })
      return { kind: 'changed', version, saved }
    })

    if (outcome.kind === 'missing') {
      ctx.logger.warn({ appLabel, versionLabel }, 'version not found')
      return { pendingExpire: false, ...(await getVersionState(appLabel)) }
    }
    if (outcome.kind === 'unchanged') {
      return { pendingExpire: true, version: outcome.version, ...(await getVersionState(appLabel)) }
    }

    const { version, saved } = outcome
    const fromState = version.status

    if (app.sendVersionRegistryActivity && ctx.req?.activities) {
      await app.sendVersionRegistryActivity(version.applicationId, versionLabel, 'pending-expire', ctx)
        .catch((err) => ctx.logger.error({ err }, 'Failed to send version registry activity'))
    }

    await audit({
      applicationId: version.applicationId,
      versionLabel,
      event: 'expiring',
      fromState,
      toState: STATES.PENDING_EXPIRE,
      reason: ctx.reason ?? 'advise-plan'
    }, ctx)

    ctx.logger.info({ appLabel, versionLabel, fromState }, 'version is pending-expire — advise mode, awaiting observed teardown')

    await app.emitUpdate('icc', {
      topic: 'ui-updates/deployments',
      type: 'version-status-changed',
      data: { applicationId: version.applicationId }
    }).catch((err) => ctx.logger.error({ err }, 'Failed to send notification to ui'))

    return { pendingExpire: true, version: saved, ...(await getVersionState(appLabel)) }
  })

  /**
   * Live (not expired) versions of the app whose workload is the given one,
   * split by what they share: the controller (Deployment / ECS service) and the
   * Service. `exceptId` leaves out the version being asked about.
   *
   * One workload normally carries one version. It carries several when the
   * deployer rolls a single Deployment to a new image instead of creating one
   * per version: pinning cannot work then (one Service backs every image), and
   * tearing the workload down for one version takes the others with it. Every
   * caller that would scale, delete or plan the teardown of a workload asks here
   * first. Skew-independent, like the rows it reads.
   */
  app.decorate('findLiveWorkloadSharers', async ({ appLabel, namespace, controllerName, serviceName, exceptId }, tx) => {
    const { entities } = app.platformatic

    // Matched by name in the database, and within the namespace: a Deployment
    // of the same name in another namespace is a different workload. The limit
    // is explicit because the mapper's default of 10 rows would silently drop
    // sharers of an application with many live versions -- and a dropped
    // sharer here is a workload scaled down under a running version.
    async function sharersOf (field, name) {
      if (!name) return []
      const rows = await entities.versionRegistry.find({
        where: {
          appLabel: { eq: appLabel },
          [field]: { eq: name },
          status: { neq: STATES.EXPIRED },
          ...(namespace ? { namespace: { eq: namespace } } : {})
        },
        limit: 100,
        tx
      })
      return rows.filter(v => v.id !== exceptId)
    }

    return {
      controller: await sharersOf('controllerName', controllerName),
      service: await sharersOf('serviceName', serviceName)
    }
  })

  app.decorate('listVersions', async (applicationId, status) => {
    // Skew-independent read: versions are recorded whether or not skew is on
    // (skew adds routing on top). Returns the rows for the Deployments view.
    const { entities } = app.platformatic
    const where = { applicationId: { eq: applicationId } }
    if (status) {
      where.status = { eq: status }
    }
    // Newest first; the route then orders the active version to the top.
    // sql-mapper's find defaults to LIMIT 10, which would silently truncate the
    // list (and the totalCount the version manager paginates on); 100 is the
    // mapper's max and far above the per-app version count.
    return entities.versionRegistry.find({
      where,
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 100
    })
  })

  /**
   * Returns a single version row by application + version label, or null.
   */
  app.decorate('getVersion', async (applicationId, versionLabel) => {
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: {
        applicationId: { eq: applicationId },
        versionLabel: { eq: versionLabel }
      },
      orderBy: [{ field: 'createdAt', direction: 'desc' }]
    })
    if (rows.length === 0) return null
    // A label repeats only across expired history; prefer the live row.
    return rows.find(r => r.status !== STATES.EXPIRED) ?? rows[0]
  })

  /**
   * Confirm signal: flip a pending-apply version to active once an external
   * actor has applied the plan (advise mode). The caller in the actuation layer
   * verifies pods registered + the live route reflects the version via machinist
   * and then calls this; the registry performs only the DB transition, keeping
   * provider reads out of the lifecycle layer. Idempotent: a version that is not
   * pending-apply is left untouched.
   */
  app.decorate('confirmActivation', async (appLabel, versionLabel, ctx) => {
    if (!enabled) throw new errors.SkewProtectionDisabled()

    const { entities, db, sql } = app.platformatic

    const result = await db.tx(async (tx) => {
      await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${appLabel}))`)
      await bumpRoutingGeneration(appLabel, tx)

      const rows = await entities.versionRegistry.find({
        where: { appLabel: { eq: appLabel }, versionLabel: { eq: versionLabel } },
        tx
      })

      // A label repeats only across expired history; act on the live row.
      const version = rows.find(r => r.status !== STATES.EXPIRED) ?? null
      if (!version || version.status !== STATES.PENDING_APPLY) {
        return { confirmed: false, version, ...(await getVersionState(appLabel, tx)) }
      }

      await funnelToActive(
        version, ctx, tx, {},
        { event: 'confirmed', fromState: STATES.PENDING_APPLY }, { confirm: true }
      )
      ctx.logger.info({ appLabel, versionLabel }, 'confirmed pending-apply version active')

      return { confirmed: true, version, ...(await getVersionState(appLabel, tx)) }
    })
    await flushDeferred(ctx)
    return result
  })

  /**
   * Desired routing if `versionLabel` were active: it becomes the production
   * version, every current active/draining demotes to draining, staged stays a
   * preview. Pure read used to render the advise-mode plan without mutating the
   * cluster.
   */
  /**
   * Routing metadata (namespace, pathPrefix, hostname) for an app, read from its
   * ACTIVE version. Versions can disagree -- an old path-based version can be
   * draining or expiring alongside a new hostname-based one -- and only the
   * active version reflects how the app is served now.
   *
   * Any caller that rebuilds the route in response to some OTHER version's
   * lifecycle event (expiry, rejection) must use this rather than the metadata
   * on the version it is acting upon. Using the departing version's shape
   * clobbers the live route: an app redeployed with `--hostname` became
   * unreachable as soon as its previous path-based version expired, because the
   * rebuilt route went back to matching the old path prefix with no hostname.
   *
   * `httproute-reconciler.js` has always resolved this from the active version;
   * the cleanup paths did not.
   */
  // The route that is actually desired now, including the active version's
  // routing metadata and the generation ordering that state. Leader recovery
  // must use this instead of reading an active label and then asking the
  // prospective-plan API to promote that label in a second snapshot.
  app.decorate('getCurrentRouting', async (appLabel) => {
    if (!enabled) return { productionVersion: null, drainingVersions: [], stagedVersions: [], routingGeneration: null }

    const snapshot = await readRoutingSnapshot(appLabel, [
      STATES.ACTIVE, STATES.DRAINING, STATES.STAGED, STATES.PENDING_APPLY
    ])

    let active = null
    const drainingVersions = []
    const stagedVersions = []
    for (const version of snapshot.rows) {
      if (version.status === STATES.ACTIVE) {
        active = version
      } else if (version.status === STATES.DRAINING) {
        drainingVersions.push(toVersionRef(version))
      } else if (version.status === STATES.STAGED) {
        stagedVersions.push(toVersionRef(version))
      }
    }

    return {
      productionVersion: active ? toVersionRef(active) : null,
      drainingVersions,
      stagedVersions,
      routingGeneration: snapshot.routingGeneration,
      applicationId: active?.applicationId ?? null,
      namespace: active?.namespace ?? null,
      pathPrefix: active?.pathPrefix ?? null,
      hostname: active?.hostname ?? null
    }
  })

  app.decorate('getActiveRouting', async (appLabel) => {
    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: { appLabel: { eq: appLabel }, status: { eq: STATES.ACTIVE } }
    })
    const active = rows[0]
    if (!active) return null
    return {
      namespace: active.namespace,
      pathPrefix: active.pathPrefix,
      hostname: active.hostname || null
    }
  })

  app.decorate('getDesiredRouting', async (appLabel, versionLabel, prospective = null) => {
    if (!enabled) return { productionVersion: null, drainingVersions: [], stagedVersions: [], routingGeneration: null }

    // One statement for both, so the generation and the state it stamps come from
    // the same snapshot. See readRoutingSnapshot for why two reads cannot work in
    // either order.
    const snapshot = await readRoutingSnapshot(appLabel, [
      STATES.ACTIVE, STATES.DRAINING, STATES.STAGED, STATES.PENDING_APPLY
    ])
    const rows = snapshot.rows
    const routingGeneration = snapshot.routingGeneration

    const ref = toVersionRef
    let productionVersion = null
    const drainingVersions = []
    const stagedVersions = []
    for (const v of rows) {
      if (v.versionLabel === versionLabel) {
        productionVersion = ref(v)
      } else if (v.status === STATES.ACTIVE || v.status === STATES.DRAINING) {
        drainingVersions.push(ref(v))
      } else if (v.status === STATES.STAGED) {
        stagedVersions.push(ref(v))
      }
    }
    // Advise deploy plans the route before the pod boots, so `versionLabel` is
    // not in the registry yet. Treat the incoming version as production; the
    // current active then routes as a draining backend. A registry row wins if
    // one already exists (re-deploy of the same label).
    if (!productionVersion && prospective) {
      productionVersion = prospective

      // A prospective version is not in the registry, so it raises no generation
      // of its own and carries the snapshot's. That orders it against the
      // registry but NOT against another prospective plan for the same
      // application: two candidates read the same snapshot, so their plans
      // compare equal and the later apply wins.
      //
      // Reserving a value would fix that and was tried, then removed. It is wrong
      // twice over: the reservation happens after the snapshot read, so a
      // transition landing in between hands a stale plan the higher generation --
      // the exact inversion the generation exists to prevent -- and it writes to
      // the database from `/deploy/plan`, which is documented as read-only. No
      // value is reserved here; the plan carries the snapshot's counter.
      //
      // Ordering a plan for state that does not exist yet needs a reservation,
      // and a reservation is a mutation. Advise consumers apply plans by hand, so
      // the residual risk is two plans for one application being applied out of
      // order by a human.
    }
    return { productionVersion, drainingVersions, stagedVersions, routingGeneration }
  })

  /**
   * Advise-ready dry-run stub: returns the steps a promote of
   * the given version would produce, without mutating the cluster. Mode-aware
   * actuation lands later; for now this surfaces the routing delta.
   *
   * @returns {{ steps: Array }|null} null when the version does not exist
   */
  app.decorate('planVersion', async (applicationId, versionLabel) => {
    if (!enabled) return { steps: [] }

    const { entities } = app.platformatic
    const rows = await entities.versionRegistry.find({
      where: {
        applicationId: { eq: applicationId },
        versionLabel: { eq: versionLabel }
      }
    })
    if (rows.length === 0) return null

    const target = rows[0]
    const steps = []

    if (target.status === STATES.ACTIVE) {
      return { steps }
    }

    if (target.status === STATES.EXPIRED) {
      steps.push({
        kind: 'Deployment',
        action: 'scale-up',
        description: `re-provision ${versionLabel} (currently expired) before it can serve`
      })
    }

    steps.push({
      kind: 'HTTPRoute',
      action: 'apply',
      description: `route default traffic to ${versionLabel}`
    })

    const actives = await entities.versionRegistry.find({
      where: {
        applicationId: { eq: applicationId },
        status: { eq: STATES.ACTIVE }
      }
    })
    for (const current of actives) {
      if (current.versionLabel !== versionLabel) {
        steps.push({
          kind: 'HTTPRoute',
          action: 'apply',
          description: `demote ${current.versionLabel} to draining`
        })
      }
    }

    return { steps }
  })

  // Notifications are queued here and sent after the transaction commits, never
  // inside it. Two reasons, and the second is the one that bites: emitting from
  // inside means the UI can be told about a state that then rolls back, and both
  // calls are HTTP to another service -- `emitUpdate` even retries -- so a slow or
  // unreachable peer holds the version's advisory lock and its database
  // transaction open for the duration, queueing every other transition for that
  // application behind it.
  // The context of an action deferred past the commit: without the transaction, which is over by then
  function afterCommit (ctx) {
    const { tx: _, __afterCommit: __, ...rest } = ctx
    return rest
  }

  function defer (ctx, fn) {
    if (!ctx.__afterCommit) ctx.__afterCommit = []
    ctx.__afterCommit.push(fn)
  }

  async function flushDeferred (ctx) {
    const queued = ctx.__afterCommit ?? []
    ctx.__afterCommit = []
    for (const fn of queued) {
      await fn().catch((err) => ctx.logger?.error?.({ err }, 'deferred notification failed'))
    }
  }

  // Raise the application's approval generation, under the same lock and for
  // the same reason as the routing generation below. Returns the new value.
  async function bumpApprovalGeneration (appLabel, tx) {
    const { sql } = app.platformatic
    const rows = await tx.query(sql`
      INSERT INTO approval_generations (app_label, generation)
      VALUES (${appLabel}, 1)
      ON CONFLICT (app_label)
      DO UPDATE SET generation = approval_generations.generation + 1
      RETURNING generation
    `)
    return Number(rows[0]?.generation ?? 1)
  }

  // Raise the application's routing generation. Must be called inside the
  // transition's own transaction, after its per-application advisory lock: the
  // lock is what makes the increment follow commit order, which a sequence cannot
  // (it assigns at statement time, so a late commit can carry an early number).
  async function bumpRoutingGeneration (appLabel, tx) {
    const { sql } = app.platformatic
    await tx.query(sql`
      INSERT INTO routing_generations (app_label, generation)
      VALUES (${appLabel}, 1)
      ON CONFLICT (app_label)
      DO UPDATE SET generation = routing_generations.generation + 1
    `)
  }

  // The routable versions AND the application's highest routing generation, in ONE
  // statement.
  //
  // One statement is the whole point. Two reads see two snapshots, and either
  // order is wrong: read the generation last and it can describe a change this
  // plan does not contain; read it first and the plan under-stamps, which is not
  // harmless either, because the provider lets an equal generation through -- so a
  // delayed plan carrying that same value could revert the newer state. A single
  // statement has one snapshot and neither race exists.
  //
  // The generation is a per-application counter (migration 009), read here in the
  // same statement as the rows so it cannot describe a different moment than the
  // state it stamps. It is bumped by bumpRoutingGeneration under the same
  // advisory lock that serializes the transition, so it follows commit order.
  async function readRoutingSnapshot (appLabel, statuses, tx) {
    const { db, sql } = app.platformatic
    const query = sql`
      SELECT
        vr.application_id AS "applicationId",
        vr.version_label AS "versionLabel",
        vr.service_name AS "serviceName",
        vr.service_port AS "servicePort",
        vr.build_deployment_id AS "buildDeploymentId",
        vr.namespace AS "namespace",
        vr.path_prefix AS "pathPrefix",
        vr.hostname AS "hostname",
        vr.status AS "status",
        g.generation AS "routingGeneration"
      FROM (
        SELECT generation FROM routing_generations WHERE app_label = ${appLabel}
        UNION ALL SELECT NULL WHERE NOT EXISTS (
          SELECT 1 FROM routing_generations WHERE app_label = ${appLabel}
        )
      ) g
      LEFT JOIN version_registry vr
        ON vr.app_label = ${appLabel}
        AND vr.status = ANY(${statuses})
    `
    const rows = tx ? await tx.query(query) : await db.query(query)

    // LEFT JOIN from the counter, not from the versions: the generation must
    // survive an application with no routable rows. Otherwise every version going
    // pending-expire or expired drops the generation to null, and a prospective
    // plan built afterwards is refused against generation-stamped rules.
    //
    // The counter repeats on every row; with no matching versions there is exactly
    // one row whose version columns are all null.
    // Null must stay null. Number(null) is 0, and 0 is a legitimate-looking
    // generation that compares below every real one -- so an application with no
    // counter would claim an ordering it does not have, and be refused, instead of
    // reading as "nothing claimed here yet".
    const raw = rows?.[0]?.routingGeneration
    const generation = raw === null || raw === undefined ? null : Number(raw)
    return {
      rows: (rows ?? []).filter(row => row.versionLabel !== null),
      routingGeneration: Number.isFinite(generation) ? generation : null
    }
  }

  async function getVersionState (appLabel, tx) {
    // One statement, same reasoning as getDesiredRouting.
    const snapshot = await readRoutingSnapshot(
      appLabel,
      [STATES.ACTIVE, STATES.DRAINING, STATES.STAGED],
      tx
    )
    const versions = snapshot.rows
    const routingGeneration = snapshot.routingGeneration

    let activeVersion = null
    const drainingVersions = []
    const stagedVersions = []

    for (const v of versions) {
      const ref = toVersionRef(v)
      if (v.status === STATES.ACTIVE) {
        activeVersion = ref
      } else if (v.status === STATES.STAGED) {
        stagedVersions.push(ref)
      } else {
        drainingVersions.push(ref)
      }
    }

    return { activeVersion, drainingVersions, stagedVersions, routingGeneration }
  }
}, {
  name: 'version-registry',
  dependencies: ['env']
})

module.exports.STATES = STATES
module.exports.TRANSITIONS = TRANSITIONS
module.exports.isLegalTransition = isLegalTransition
