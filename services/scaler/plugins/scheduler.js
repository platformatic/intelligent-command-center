'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { setTimeout: sleep } = require('node:timers/promises')
const { assertValidTickMinutes, nextBoundaryDelayMs } = require('../lib/scheduler/tick')

module.exports = fp(async function (app) {
  const enabled = app.env.PLT_SCALER_SCHEDULER_ENABLED
  const tickMinutes = Number(app.env.PLT_SCALER_SCHEDULER_TICK_MINUTES)
  assertValidTickMinutes(tickMinutes)

  const intervalMs = tickMinutes * 60 * 1000
  const softLimitTtlSeconds = tickMinutes * 60 * 2 // ~2× tick

  // Local copy of the horizon builder's clamp (lib/pattern-predictor/horizon.js) — this plugin
  // must not require lib/pattern-predictor, which is absent in the OSS build.
  function clampMin (value, hardMin, hardMax) {
    let v = value
    if (hardMin != null && v < hardMin) v = hardMin
    if (hardMax != null && v > hardMax) v = hardMax
    return v
  }

  // ---- Reconcile: the tick READS the authoritative plan (scheduled_slots) ----
  // The row covering `now` is the floor, re-clamped into the CURRENT hard window as defense in
  // depth — the plan already stores clamped values, but a missed rebuild must never let a stale
  // floor breach the hard window; a divergence here is the signature of a missed rebuild trigger,
  // so it WARNs. No row → no floor (silent: failure visibility lives at the builder side).
  app.decorate('reconcileScheduleApplication', async (applicationId, now) => {
    const rows = await app.platformatic.entities.scheduledSlot.find({
      fields: ['value', 'unclampedValue', 'suggestionId'],
      where: {
        applicationId: { eq: applicationId },
        slotStart: { lte: new Date(now) },
        slotEnd: { gt: new Date(now) }
      },
      limit: 1
    })

    if (rows.length === 0) {
      await app.store.clearSoftLimits(applicationId)
    } else {
      const hard = await app.getScaleConfig(applicationId)
      const min = clampMin(rows[0].value, hard?.minPods ?? null, hard?.maxPods ?? null)
      if (min !== rows[0].value) {
        app.log.warn(
          { applicationId, planValue: rows[0].value, enforced: min },
          'scheduler: plan value re-clamped at tick — missed rebuild trigger?')
      }
      await app.store.saveSoftLimits(applicationId, { min, max: null, scheduleIds: [] }, softLimitTtlSeconds)
    }

    // Writing the floor is not enough — the algorithms only apply limits as a CLAMP on a decision
    // they are already making, and v2 only decides when pods stream signals. An idle application
    // would sit below a scheduled floor forever. So actuate it, exactly as saveScaleConfig does for
    // hard limits. Idempotent: it only touches the controller when the replica count is outside the
    // window.
    await app.enforceScalingLimits(applicationId)
  })

  app.decorate('reconcileSchedules', async (now) => {
    if (!app.listSuggestionApps) return
    const apps = await app.listSuggestionApps()
    // Each application is independent (separate Valkey keys) → reconcile in parallel.
    await Promise.all(apps.map(async (applicationId) => {
      try {
        await app.reconcileScheduleApplication(applicationId, now)
      } catch (err) {
        app.log.error({ err, applicationId }, 'scheduler: reconcile failed for application')
      }
    }))
  })

  // Once-per-CLUSTER-day maintenance: flip expired suggestions, then roll the authoritative plan
  // forward (it's anchored at build time, so it needs a daily rebuild as new days enter / old ones
  // age out). Keyed to the cluster day so the nightly regeneration runs right after the cluster's
  // midnight — "today's slots are forecast before they happen" in the calendar the model uses.
  //
  // The scaler owns recovery (spec §5): the day-gate advances ONLY on success; a failure logs an
  // ERROR and schedules a retry with escalating backoff (1m → 5m → 30m, capped) instead of
  // silently waiting for tomorrow.
  const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000]
  let maintenance = { day: null, attempts: 0, nextRetryAt: 0 }

  app.decorate('maintainSuggestions', async (now) => {
    const dt = DateTime.fromMillis(now, { zone: app.env.PLT_SCALER_TIME_SLOT_TIMEZONE })
    const today = dt.year * 10000 + dt.month * 100 + dt.day
    if (today === maintenance.day) return // already succeeded today
    if (now < maintenance.nextRetryAt) return // inside backoff after a failure

    try {
      // 1. The nightly run: re-model every slot and replace the candidate suggestions. Not done on
      //    window close — a closing window only changes its own slot's series (time-slot-stats.js).
      if (app.updateAllPredictions) await app.updateAllPredictions()
      // 2. Retire accepted suggestions past their `until` — each flip rebuilds its app's plan
      //    atomically through the choke point.
      if (app.expireDueSuggestions) await app.expireDueSuggestions(now)
      // 3. Roll the plan forward for every app with active suggestions (throws on any failure).
      if (app.rebuildAllScheduledSlots) await app.rebuildAllScheduledSlots()
      maintenance = { day: today, attempts: 0, nextRetryAt: 0 }
    } catch (err) {
      maintenance.attempts++
      const delay = RETRY_DELAYS_MS[Math.min(maintenance.attempts - 1, RETRY_DELAYS_MS.length - 1)]
      maintenance.nextRetryAt = now + delay
      app.log.error(
        { err, attempts: maintenance.attempts, retryInMs: delay },
        'scheduler: daily maintenance failed — will retry')
    }
  })

  // ---- Tick (leader-gated; started by the leader plugin) ----
  let controller = null
  let closed = false

  async function loop () {
    const { signal } = controller
    // Leader-start full rebuild (spec §2): heals env changes across redeploys, drift after
    // failover, and manual tampering — no staleness detection needed, just rebuild.
    if (app.rebuildAllScheduledSlots) {
      try {
        await app.rebuildAllScheduledSlots()
      } catch (err) {
        app.log.error({ err }, 'scheduler: leader-start horizon rebuild failed')
      }
    }
    while (!signal.aborted) {
      try {
        await sleep(nextBoundaryDelayMs(Date.now(), intervalMs), null, { signal })
      } catch {
        return // aborted while waiting for the next boundary
      }
      try {
        await app.maintainSuggestions(Date.now())
      } catch (err) {
        app.log.error({ err }, 'scheduler: suggestion maintenance failed')
      }
      try {
        await app.reconcileSchedules(Date.now())
      } catch (err) {
        app.log.error({ err }, 'scheduler: reconcile tick failed')
      }
    }
  }

  app.decorate('startScheduler', () => {
    if (!enabled || closed) return
    if (controller && !controller.signal.aborted) return
    controller = new AbortController()
    app.log.info({ tickMinutes }, 'Starting scheduler tick')
    loop()
  })

  app.decorate('stopScheduler', () => {
    if (controller) {
      controller.abort()
      controller = null
    }
  })

  app.addHook('onClose', async () => {
    closed = true
    app.stopScheduler()
  })
}, {
  name: 'scheduler',
  dependencies: ['env', 'store', 'scale-config']
})
