'use strict'

const { setTimeout } = require('node:timers/promises')
const fp = require('fastify-plugin')
const { createVersionRPS } = require('../lib/version-rps')
const { resolveActuation } = require('../lib/actuation')

const policies = {
  'http-traffic': require('../lib/expire-policies/http-traffic'),
  workflow: require('../lib/expire-policies/workflow')
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  if (!enabled) return

  const checkIntervalMs = app.env.PLT_SKEW_CHECK_INTERVAL_MS
  const trafficWindowMs = app.env.PLT_SKEW_TRAFFIC_WINDOW_MS
  const metricsUrl = app.env.PLT_METRICS_URL
  const workflowUrl = app.env.PLT_WORKFLOW_URL

  let controller = null
  let isServerClosed = false

  const getVersionRPS = createVersionRPS({
    metricsUrl,
    trafficWindowMs,
    log: app.log
  })

  if (!app.hasDecorator('getVersionRPS')) {
    app.decorate('getVersionRPS', getVersionRPS)
  }

  // The version manager's traffic column reads over its own, shorter window:
  // the expiry window is sized to be sure a version is idle, which makes the
  // displayed average lag a rollout by that whole window.
  const displayWindowMs = app.env.PLT_SKEW_RPS_DISPLAY_WINDOW_MS
  if (!app.hasDecorator('versionTrafficDisplay')) {
    app.decorate('versionTrafficDisplay', {
      windowMs: displayWindowMs,
      getRPS: createVersionRPS({ metricsUrl, trafficWindowMs: displayWindowMs, log: app.log })
    })
  }

  // Record the "you should expire this" nudge ONCE per version. In advise mode
  // ICC only advises; without this guard the checker would append a recommendation
  // to the audit on every interval and flood the timeline.
  const recommended = new Set()
  async function recommendOnce (version, reason, ctx) {
    if (recommended.has(version.id)) return
    recommended.add(version.id)
    await recommendExpire(version, reason, ctx)
  }

  // Advise mode: instead of scaling the workload down, the checker records a
  // recommendation and leaves the version draining. Kubernetes retains its
  // command hint; ECS records structured intent and leaves AWS reconciliation
  // to machinist or the customer's automation.
  async function recommendExpire (version, reason, ctx) {
    app.log.info({
      appLabel: version.appLabel,
      versionLabel: version.versionLabel,
      reason
    }, 'advise mode — recommending expire instead of executing')
    if (app.recordVersionAudit) {
      const k8s = (app.env.PLT_MACHINIST_PROVIDER ?? 'k8s') === 'k8s'
      // A workload another live version still runs on must not be scaled down,
      // so the recommendation names the sharers instead of a command.
      const { controller: sharers } = await app.findLiveWorkloadSharers({
        appLabel: version.appLabel,
        namespace: version.namespace,
        controllerName: version.controllerName,
        exceptId: version.id
      })
      const teardown = sharers.length > 0
        ? { workloadSharedWith: sharers.map(v => v.versionLabel) }
        : k8s
          ? { command: `kubectl -n ${version.namespace} scale deployment/${version.controllerName} --replicas=0` }
          : { manifest: { namespace: version.namespace, name: version.controllerName, replicas: 0 } }
      await app.recordVersionAudit({
        applicationId: version.applicationId,
        versionLabel: version.versionLabel,
        event: 'recommendation',
        reason,
        detail: { action: 'expire', ...teardown }
      }, ctx)
    }
  }

  // Advise mode: a version the customer chose to expire sits in `pending-expire`
  // until ICC observes its workload torn down, then flips to `expired`. This is
  // the teardown mirror of pending-apply-checker's confirm-activation poll. ICC
  // actuates nothing; it only reflects the observed teardown.
  async function confirmPendingExpires () {
    const { entities } = app.platformatic
    const pending = await entities.versionRegistry.find({
      where: { status: { eq: 'pending-expire' } }
    })
    if (pending.length === 0) return

    const ctx = { logger: app.log, actor: { type: 'system', name: 'draining-checker' } }
    for (const version of pending) {
      if (await app.getApplicationById(version.applicationId) === null) continue

      // Two ways a version lands here, and they need opposite handling.
      //
      // In advise mode ICC actuates nothing, so it waits and observes the
      // customer's teardown. In observe/manage ICC owns the teardown, so a
      // version sitting here means an earlier attempt failed part-way -- almost
      // always a transient routing error -- and the fix is to run it again.
      // Observing would wait forever for something only ICC does.
      const { mode } = await app.resolveActuationMode(version.applicationId)
      const { routing } = resolveActuation(mode)
      if (routing === 'apply') {
        const retry = await app.expireAndCleanup(version, ctx).catch((err) => {
          app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
            'pending-expire: teardown retry failed; will retry again')
          return { expired: false }
        })
        if (retry.expired) {
          app.log.info({ appLabel: version.appLabel, versionLabel: version.versionLabel },
            'pending-expire: teardown retry succeeded -- version expired')
        }
        continue
      }

      const teardown = await app.confirmTeardown(version, ctx).catch((err) => {
        app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
          'failed to confirm pending-expire teardown')
        return { confirmed: false }
      })
      if (teardown.confirmed) {
        app.log.info({ appLabel: version.appLabel, versionLabel: version.versionLabel },
          'pending-expire: teardown observed — version expired')
      }
    }
  }

  async function checkDrainingVersions () {
    const { entities } = app.platformatic

    await confirmPendingExpires()

    const drainingVersions = await entities.versionRegistry.find({
      where: { status: { eq: 'draining' } }
    })

    if (drainingVersions.length === 0) return

    app.log.info({ count: drainingVersions.length }, 'checking draining versions')

    const now = Date.now()
    // Non-anonymous actor for audit: the draining-checker attributes its
    // expirations to itself, with a per-branch reason (max-alive / traffic-zero).
    const ctx = { logger: app.log, actor: { type: 'system', name: 'draining-checker' } }

    for (const version of drainingVersions) {
      if (await app.getApplicationById(version.applicationId) === null) continue

      const drainedAt = version.drainedAt
        ? new Date(version.drainedAt).getTime()
        : new Date(version.createdAt).getTime()

      const skewPolicy = await app.resolveSkewPolicy(version.applicationId)
      const adviseMode = resolveActuation(skewPolicy.mode).routing === 'plan'
      const drainAge = now - drainedAt
      const policyName = version.expirePolicy || 'http-traffic'
      const policy = policies[policyName] ?? policies['http-traffic']
      const isWorkflow = policyName === 'workflow'

      const gracePeriodMs = isWorkflow ? skewPolicy.workflowGracePeriodMs : skewPolicy.httpGracePeriodMs
      const maxAliveMs = isWorkflow ? skewPolicy.workflowMaxAliveMs : skewPolicy.httpMaxAliveMs

      app.log.info({
        appLabel: version.appLabel,
        versionLabel: version.versionLabel,
        expirePolicy: policyName,
        drainAgeSec: Math.round(drainAge / 1000),
        gracePeriodSec: Math.round(gracePeriodMs / 1000),
        maxAliveSec: Math.round(maxAliveMs / 1000)
      }, 'evaluating draining version')

      // A version whose pods run Durable Objects (Lavoratore) is asked to drain
      // them on every check, from the moment it drains, whatever its policy and
      // traffic say: the policy decides when nobody needs the version, the drain
      // is the condition for tearing it down (see durable-objects.js). In every
      // mode: the drain is a command to the application, not a change of the
      // cluster, and the version is draining only once the new one is live.
      const durable = app.deploymentHasDurableObjects ? await app.deploymentHasDurableObjects(version.deploymentId, ctx) : false
      let drained = true

      if (durable) {
        const drain = await app.drainDurableObjectsVersion(version, ctx).catch(err => {
          app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel }, 'failed to drain the Durable Objects of the draining version')
          return null
        })
        drained = drain?.status === 'drained'
      }

      // Advise mode: ICC never force-expires a draining version. It records a
      // single recommendation once the version is ripe; the customer decides to
      // expire it (-> pending-expire), and the teardown is then confirmed by
      // confirmPendingExpires above. The grace/max-alive/traffic branches below
      // are the manage-mode force path. A version whose Durable Objects are not
      // drained is not ripe: the recommendation waits for them, and past
      // max-alive the version is reported as overdue instead.
      if (adviseMode) {
        if (!drained) {
          if (drainAge > maxAliveMs) {
            await app.markDurableObjectsOverdue(version, ctx).catch(err => {
              app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel }, 'failed to mark the draining version overdue')
            })
          }
        } else if (drainAge >= gracePeriodMs) {
          await recommendOnce(version, drainAge > maxAliveMs ? 'max-alive' : 'traffic-zero', ctx)
        }
        continue
      }

      // 1. Within grace period — keep alive unconditionally
      if (drainAge < gracePeriodMs) {
        app.log.info({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel,
          remainingSec: Math.round((gracePeriodMs - drainAge) / 1000)
        }, 'within grace period — skipping')
        continue
      }

      // 2. Past max alive — force expire regardless (manage mode; advise returned above).
      // Unless its Durable Objects are not drained yet: then the version is
      // reported as overdue and kept, since killing it would lose the warm
      // handover of its objects; only a manual expiry does that.
      if (drainAge > maxAliveMs && !drained) {
        await app.markDurableObjectsOverdue(version, ctx).catch(err => {
          app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel }, 'failed to mark the draining version overdue')
        })
        continue
      }

      if (drainAge > maxAliveMs) {
        app.log.info({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel
        }, 'expiring draining version — max alive exceeded')

        if (policy.forceExpire) {
          await policy.forceExpire(version, { log: app.log, workflowUrl })
        }

        try {
          ctx.reason = 'max-alive'
          await app.expireAndCleanup(version, ctx)
        } catch (err) {
          app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
            'failed to expire draining version')
        }
        continue
      }

      // 3. Between grace period and max alive — run policy checks
      // Don't check RPS until the version has been draining longer than the
      // traffic window. The Prometheus query covers `trafficWindowMs` — if the
      // version was drained more recently than that, the metric will include
      // traffic from before the drain and a zero result is misleading.
      if (drainAge < trafficWindowMs) {
        app.log.info({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel,
          drainAgeSec: Math.round(drainAge / 1000),
          trafficWindowSec: Math.round(trafficWindowMs / 1000)
        }, 'drain age less than traffic window — skipping policy check')
        continue
      }

      const expire = await policy.shouldExpire(version, { getVersionRPS, log: app.log, workflowUrl })

      if (expire && !drained) {
        app.log.info({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel,
          drainStatus: version.drainStatus?.status
        }, 'policy check passed, but the Durable Objects of the version are not drained yet — keeping it')
        continue
      }

      if (expire) {
        app.log.info({
          appLabel: version.appLabel,
          versionLabel: version.versionLabel
        }, 'expiring draining version — policy check passed')

        try {
          ctx.reason = 'traffic-zero'
          await app.expireAndCleanup(version, ctx)
        } catch (err) {
          app.log.error({ err, appLabel: version.appLabel, versionLabel: version.versionLabel },
            'failed to expire draining version')
        }
      }
    }
  }

  async function scheduleCheck () {
    // The loop can be closed (controller nulled) while an in-flight check awaits;
    // the recursive scheduleCheck() that follows must not destructure a null
    // controller. Bail out if we were stopped in the meantime.
    if (!controller) return
    const { signal } = controller

    if (signal.aborted) return

    try {
      await setTimeout(checkIntervalMs, null, { signal })
      if (!signal.aborted) {
        try {
          await checkDrainingVersions()
        } catch (err) {
          app.log.error({ err }, 'error during draining version check')
        }
        scheduleCheck()
      }
    } catch (err) {
      if (err.name === 'AbortError') return
      app.log.error({ err }, 'error in draining checker schedule, retrying')
      try {
        await setTimeout(1000, null, { signal })
        scheduleCheck()
      } catch (delayErr) {
        if (delayErr.name === 'AbortError') return
        app.log.error({ err: delayErr }, 'error in draining checker retry delay')
      }
    }
  }

  app.onBecomeLeader(async () => {
    if (isServerClosed) return
    controller = new AbortController()
    app.log.info('leader acquired — starting draining version checker')
    scheduleCheck()
  })

  app.onLoseLeadership(async () => {
    if (controller) {
      controller.abort()
      controller = null
      app.log.info('leadership lost — stopped draining version checker')
    }
  })

  app.addHook('onClose', async () => {
    isServerClosed = true
    if (controller) {
      controller.abort()
      controller = null
      app.log.info('stopped draining version checker')
    }
  })
}, {
  name: 'draining-checker',
  dependencies: ['env', 'leader', 'applications', 'version-registry', 'version-cleanup', 'skew-policy']
})
