'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { resolveTimeWindowWinners } = require('../../lib/planner/schedule-resolver')
const { getSchedulesInForceWhere } = require('./utils')

// Enforces schedules. Per application, the next 24 hours of winners (which schedule sets the minimum in each time
// window) are resolved once and kept in memory; they are resolved again when the application's schedules change
// (notified by updateApplicationPlan, or seen in their updated_at at a tick), and when less than an
// hour of them is left. Each tick enforces the current window's winner and records it in
// applied_limits (the past), for every application the scaler manages. Leader only: other instances forward plan
// updates and hard-limit changes to the leader.

// How often the current time window's minimum is enforced (and its soft limits' TTL renewed).
// A whole minute, so every time window start (a whole minute of the cluster's clock) is a tick.
const TICK_MINUTES = 1
const PLAN_HOURS = 24
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const MINUTES_PER_DAY = 24 * 60

// The instants a local time of day has: none in a skipped hour (luxon moves it forward by the gap), two in a
// repeated hour. A DST shift is at most an hour, so the offset 3 hours earlier finds the first of two.
function getLocalTimeInstants (localDate, minutesIntoDay, timeZone) {
  const hour = Math.floor(minutesIntoDay / 60)
  const minute = minutesIntoDay % 60
  const localTime = DateTime.fromObject({ ...localDate, hour, minute }, { zone: timeZone })
  const offsetBefore = localTime.minus({ hours: 3 }).offset
  const earlierLocalTime = localTime.plus({ minutes: localTime.offset - offsetBefore })
  const isRepeatedTime = earlierLocalTime < localTime && earlierLocalTime.hour === hour && earlierLocalTime.minute === minute
  return isRepeatedTime ? [earlierLocalTime.toMillis(), localTime.toMillis()] : [localTime.toMillis()]
}

// Time windows follow the cluster's local time: the local time of day floored to the window length,
// so a half-hour timezone shifts them off the epoch's. Across a DST change the window started at
// the latest instant of that local time not after ts; a window whose start was skipped and moved
// past ts leaves ts in the previous window.
function getTimeWindowStart (ts, clusterTimeZone, timeWindowMinutes) {
  const tsInCluster = DateTime.fromMillis(ts, { zone: clusterTimeZone })
  const minutesIntoDay = tsInCluster.hour * 60 + tsInCluster.minute
  let localDate = { year: tsInCluster.year, month: tsInCluster.month, day: tsInCluster.day }
  let timeWindowMinutesIntoDay = Math.floor(minutesIntoDay / timeWindowMinutes) * timeWindowMinutes
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeWindowStarts = getLocalTimeInstants(localDate, timeWindowMinutesIntoDay, clusterTimeZone)
    const startedTimeWindowStarts = timeWindowStarts.filter((timeWindowStart) => timeWindowStart <= ts)
    if (startedTimeWindowStarts.length > 0) {
      return Math.max(...startedTimeWindowStarts)
    }
    timeWindowMinutesIntoDay -= timeWindowMinutes
    if (timeWindowMinutesIntoDay < 0) {
      const previousDay = tsInCluster.minus({ days: 1 })
      localDate = { year: previousDay.year, month: previousDay.month, day: previousDay.day }
      timeWindowMinutesIntoDay += MINUTES_PER_DAY
    }
  }
  /* c8 ignore next */
  throw new Error(`no time window start for ${new Date(ts).toISOString()} in ${clusterTimeZone}`)
}

function getNextTickTs (now) {
  const tickMs = TICK_MINUTES * 60 * 1000
  return now - now % tickMs + tickMs
}

module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  const { db, sql, entities } = app.platformatic
  const isPlanEnforcerEnabled = app.env.PLT_SCALER_SCHEDULER_ENABLED
  const clusterTimeZone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const timeWindowMs = timeWindowMinutes * 60 * 1000

  // A plan is cached as soon as its build starts; an enforcement whose plan was replaced meanwhile starts again.
  const planByApplicationId = new Map()
  // One enforcement at a time per application: a later one never lands before an earlier one.
  const enforcementByApplicationId = new Map()
  // The soft minimum last actuated (null: none). Each tick re-saves the soft limits (their TTL) but calls the
  // machinist only when this changes, or once after the plan enforcer starts.
  const enforcedSoftMinPodsByApplicationId = new Map()
  let planEnforcerRun = null
  let isClosed = false
  let lastAppliedLimitsPruneTs = 0

  function getClusterTimeWindowStart (ts) {
    return getTimeWindowStart(ts, clusterTimeZone, timeWindowMinutes)
  }

  // The start of the time window after the one starting at `timeWindowStart`. A DST change makes
  // a window at most an hour longer, so the hour after its length is in the next one.
  function getNextTimeWindowStart (timeWindowStart) {
    const followingTimeWindowStart = getClusterTimeWindowStart(timeWindowStart + timeWindowMs)
    if (followingTimeWindowStart > timeWindowStart) return followingTimeWindowStart
    return getClusterTimeWindowStart(timeWindowStart + timeWindowMs + HOUR_MS)
  }

  async function getSchedulesChangedAtTs (applicationId) {
    const [{ changedAt }] = await db.query(sql`
      SELECT max(updated_at) AS "changedAt" FROM schedules WHERE application_id = ${applicationId}
    `)
    return changedAt?.getTime() ?? 0
  }

  // The application's schedules in force at `ts`, as the resolver reads them
  function getPlanSchedules (applicationId, ts) {
    return entities.schedule.find({
      fields: [
        'id',
        'pods',
        'position',
        'source',
        'start',
        'durationMinutes',
        'timeZone',
        'recurrence'
      ],
      where: {
        applicationId: { eq: applicationId },
        ...getSchedulesInForceWhere(ts)
      },
      paginate: false
    })
  }

  // changedAtTs is read first: a change committed after it is newer than the plan, and found at the next tick.
  async function getPlanWinners (applicationId, rangeStartTs, rangeEndTs) {
    const changedAtTs = await getSchedulesChangedAtTs(applicationId)
    const schedules = await getPlanSchedules(applicationId, rangeStartTs)
    const timeWindowWinners = resolveTimeWindowWinners({ schedules, rangeStartTs, rangeEndTs, timeWindowMinutes })
    return { changedAtTs, timeWindowWinners }
  }

  function getPlan (applicationId, timeWindowStart) {
    const plan = planByApplicationId.get(applicationId)
    // The plan counts windows in real time from its start: after a DST change that moves the cluster's windows off
    // that grid (windows longer than the shift), it is resolved again from the current window.
    const isOnPlanGrid = plan && (timeWindowStart - plan.rangeStartTs) % timeWindowMs === 0
    const isPlanCurrent = isOnPlanGrid && timeWindowStart >= plan.rangeStartTs &&
      timeWindowStart < plan.rangeEndTs - HOUR_MS
    if (isPlanCurrent) {
      return plan
    }
    const rangeEndTs = timeWindowStart + PLAN_HOURS * HOUR_MS
    const planWinnersPromise = getPlanWinners(applicationId, timeWindowStart, rangeEndTs)
    const builtPlan = { rangeStartTs: timeWindowStart, rangeEndTs, planWinnersPromise }
    planByApplicationId.set(applicationId, builtPlan)
    planWinnersPromise.catch(() => deletePlan(applicationId, builtPlan))
    return builtPlan
  }

  function deletePlan (applicationId, plan) {
    if (planByApplicationId.get(applicationId) === plan) {
      planByApplicationId.delete(applicationId)
    }
  }

  // The minimum in force at `now`, recorded as the time window's: one row a window, the last set
  // in it
  async function saveAppliedLimit (applicationId, now, { minPods, scheduleId }) {
    const timeWindowStart = new Date(getClusterTimeWindowStart(now))
    await db.query(sql`
      INSERT INTO applied_limits (application_id, window_start, min_pods, schedule_id)
      VALUES (${applicationId}, ${timeWindowStart}, ${minPods}, ${scheduleId})
      ON CONFLICT (application_id, window_start)
      DO UPDATE SET min_pods = EXCLUDED.min_pods, schedule_id = EXCLUDED.schedule_id
      WHERE (applied_limits.min_pods, applied_limits.schedule_id)
        IS DISTINCT FROM (EXCLUDED.min_pods, EXCLUDED.schedule_id)
    `)
  }

  // The plan and hard limits for the current window. A plan replaced while it was read
  // (updateApplicationPlan), or older than the application's last change seen at a tick, is read
  // again.
  async function getCurrentPlanWinners (applicationId, timeWindowStart, schedulesChangedAtTs) {
    for (let attempt = 0; ; attempt++) {
      const plan = getPlan(applicationId, timeWindowStart)
      const [planWinners, hardLimits] = await Promise.all([
        plan.planWinnersPromise,
        app.getHardLimits(applicationId)
      ])
      const isPlanReplaced = planByApplicationId.get(applicationId) !== plan
      const isPlanStale = planWinners.changedAtTs < schedulesChangedAtTs
      if (isPlanStale) {
        deletePlan(applicationId, plan)
      }
      if (attempt >= 2 || (!isPlanReplaced && !isPlanStale)) {
        return { timeWindowWinners: planWinners.timeWindowWinners, hardLimits }
      }
    }
  }

  // No schedule sets the window's minimum: only the application's own one recorded. Soft limits
  // left over (a schedule just ended, or an end this instance was not notified of) are cleared and
  // actuated; an idle application costs no machinist call. `isActuationForced`: its hard limits
  // actuated whatever is left over (after a start, an earlier leader may have pushed a schedule's
  // minimum whose soft limits expired since)
  async function enforceHardLimits (applicationId, now, hardMinPods, isActuationForced) {
    const softLimits = await app.store.getSoftLimits(applicationId)
    const enforcedSoftMinPods = enforcedSoftMinPodsByApplicationId.get(applicationId)
    const hasSoftMinPods = softLimits !== null || enforcedSoftMinPods != null
    await Promise.all([
      saveAppliedLimit(applicationId, now, { minPods: hardMinPods, scheduleId: null }),
      softLimits !== null ? app.store.clearSoftLimits(applicationId) : null
    ])
    if (hasSoftMinPods || isActuationForced) {
      await app.enforceScalingLimits(applicationId)
    }
    enforcedSoftMinPodsByApplicationId.delete(applicationId)
  }

  async function actuateSoftMinPods (applicationId, softMinPods, isActuationForced) {
    const isSoftMinPodsEnforced = enforcedSoftMinPodsByApplicationId.has(applicationId) &&
      enforcedSoftMinPodsByApplicationId.get(applicationId) === softMinPods
    if (isSoftMinPodsEnforced && !isActuationForced) {
      return
    }
    await app.enforceScalingLimits(applicationId)
    enforcedSoftMinPodsByApplicationId.set(applicationId, softMinPods)
  }

  // The current window's winner, clamped to the hard limits, recorded and set as soft limits, then actuated.
  async function enforcePlan (
    applicationId,
    now,
    { schedulesChangedAtTs = 0, isActuationForced = false } = {}
  ) {
    const timeWindowStart = getClusterTimeWindowStart(now)
    const { timeWindowWinners, hardLimits } = await getCurrentPlanWinners(
      applicationId,
      timeWindowStart,
      schedulesChangedAtTs
    )
    const timeWindowWinner = timeWindowWinners.get(timeWindowStart)
    if (!timeWindowWinner) {
      await enforceHardLimits(applicationId, now, hardLimits.minPods, isActuationForced)
      return
    }
    const { minPods, scheduleId } = getTimeWindowLimit(timeWindowWinner, hardLimits)
    // Outlives a missed tick, not a stopped plan enforcer: without a leader the soft limits expire.
    const softLimitTtlSeconds = (TICK_MINUTES + 5) * 60
    await Promise.all([
      saveAppliedLimit(applicationId, now, { minPods, scheduleId }),
      app.store.saveSoftLimits(applicationId, { min: minPods, max: null }, softLimitTtlSeconds)
    ])
    await actuateSoftMinPods(applicationId, minPods, isActuationForced)
  }

  // Runs `enforce` after the application's enforcements already queued
  function queueEnforcement (applicationId, enforce) {
    const previousEnforcement = enforcementByApplicationId.get(applicationId) ?? Promise.resolve()
    const enforcement = previousEnforcement
      .catch(() => {})
      .then(enforce)
    enforcementByApplicationId.set(applicationId, enforcement)
    const deleteEnforcement = () => {
      if (enforcementByApplicationId.get(applicationId) === enforcement) {
        enforcementByApplicationId.delete(applicationId)
      }
    }
    enforcement.then(deleteEnforcement, deleteEnforcement)
    return enforcement
  }

  // Every application the scaler manages (schedules or hard limits), with its last change to its schedules. Schedules
  // that ended over a day ago are left out: an application's soft limits are cleared once after its schedules end.
  async function getManagedApplications (now) {
    const managedApplications = await db.query(sql`
      SELECT
        application_id AS "applicationId",
        max(changed_at) AS "changedAt",
        bool_or(has_schedules_in_force) AS "hasSchedulesInForce"
      FROM (
        SELECT application_id, updated_at AS changed_at, (ends_at IS NULL OR ends_at > ${new Date(now)}) AS has_schedules_in_force
        FROM schedules
        WHERE ends_at IS NULL OR ends_at > ${new Date(now - DAY_MS)}

        UNION ALL
        SELECT DISTINCT application_id, NULL::timestamptz, false FROM application_scale_configs
      ) application_changes
      GROUP BY application_id
    `)
    return managedApplications.map(({ applicationId, changedAt, hasSchedulesInForce }) => {
      return { applicationId, changedAtTs: changedAt?.getTime() ?? 0, hasSchedulesInForce }
    })
  }

  // An application whose schedules have all ended has its soft limits cleared once more; then its plan is dropped.
  // `isStartRun`: the enforcer's first run, the limits in force actuated. The plan is looked up in
  // the application's queue: one a save built meanwhile is enforced, not cleared.
  async function enforceManagedApplication ({ applicationId, changedAtTs, hasSchedulesInForce }, now, isStartRun) {
    await queueEnforcement(applicationId, async () => {
      const hasPlan = planByApplicationId.has(applicationId)
      if (!hasSchedulesInForce && !hasPlan) {
        const hardLimits = await app.getHardLimits(applicationId)
        await enforceHardLimits(applicationId, now, hardLimits.minPods, isStartRun)
        return
      }
      await enforcePlan(applicationId, now, {
        schedulesChangedAtTs: changedAtTs,
        isActuationForced: isStartRun
      })
      if (!hasSchedulesInForce) {
        planByApplicationId.delete(applicationId)
        enforcedSoftMinPodsByApplicationId.delete(applicationId)
      }
    })
  }

  async function deleteExpiredAppliedLimits (now) {
    if (now - lastAppliedLimitsPruneTs < DAY_MS) {
      return
    }
    const expiredWindowStart = DateTime.fromMillis(now).minus({ years: 1 }).toJSDate()
    await entities.appliedLimit.delete({
      where: { windowStart: { lt: expiredWindowStart } },
      fields: ['applicationId']
    })
    lastAppliedLimitsPruneTs = now
  }

  // `isStartRun`: the enforcer's first run, every application's limits in force actuated
  async function enforcePlans (now, isStartRun = false) {
    const managedApplications = await getManagedApplications(now)
    const [appliedLimitsPrune, ...applicationEnforcements] = await Promise.allSettled([
      deleteExpiredAppliedLimits(now),
      ...managedApplications.map((managedApplication) => {
        return enforceManagedApplication(managedApplication, now, isStartRun)
      })
    ])
    if (appliedLimitsPrune.status === 'rejected') {
      app.log.error({ err: appliedLimitsPrune.reason }, 'applied limits pruning failed')
    }
    applicationEnforcements.forEach((applicationEnforcement, i) => {
      if (applicationEnforcement.status === 'rejected') {
        const applicationId = managedApplications[i].applicationId
        const err = applicationEnforcement.reason
        app.log.error({ err, applicationId }, 'plan enforcement failed')
      }
    })
  }

  // Plans live in the leader's memory: a non-leader notifies the leader, which re-enforces the
  // current window, resolving the plan again first when it changed.
  async function notifyLeader (applicationId, isPlanChanged) {
    if (!app.notifyApplicationPlanUpdate || app.isScalerLeader()) {
      return
    }
    try {
      await app.notifyApplicationPlanUpdate(applicationId, isPlanChanged)
    } catch (err) {
      app.log.error({ err, applicationId }, 'plan update notification failed')
    }
  }

  // Enforces and actuates the current window now. Never rejects: the change is saved, a failure is logged and the
  // next tick enforces it.
  async function enforceCurrentTimeWindow (applicationId) {
    try {
      const now = Date.now()
      await queueEnforcement(applicationId, () => {
        return enforcePlan(applicationId, now, { isActuationForced: true })
      })
    } catch (err) {
      app.log.error({ err, applicationId }, 'plan enforcement failed')
    }
  }

  // Called after the hard limits change: the plan stays, only its clamp changes, so the current
  // window is enforced again.
  async function enforceCurrentApplicationPlan (applicationId) {
    if (!planEnforcerRun) {
      await notifyLeader(applicationId, false)
      return
    }
    await enforceCurrentTimeWindow(applicationId)
  }

  // Called after an application's schedules change.
  async function updateApplicationPlan (applicationId) {
    planByApplicationId.delete(applicationId)
    if (!planEnforcerRun) {
      await notifyLeader(applicationId, true)
      return
    }
    await enforceCurrentTimeWindow(applicationId)
  }

  function scheduleTick (run) {
    const nextTickTs = getNextTickTs(Date.now())
    run.timer = setTimeout(async () => {
      // (a timer can fire 1 ms early: still the previous time window by the clock)
      const now = Math.max(Date.now(), nextTickTs)
      await enforcePlans(now).catch((err) => app.log.error({ err }, 'plan enforcer tick failed'))
      if (planEnforcerRun === run) {
        scheduleTick(run)
      }
    }, nextTickTs - Date.now())
  }

  // → its first run, done (never rejects: a failure is logged)
  async function startPlanEnforcer () {
    if (!isPlanEnforcerEnabled || isClosed || planEnforcerRun) {
      return
    }
    app.log.info('Starting plan enforcer')
    const run = { timer: null }
    planEnforcerRun = run
    planByApplicationId.clear()
    enforcedSoftMinPodsByApplicationId.clear()
    lastAppliedLimitsPruneTs = 0
    scheduleTick(run)
    await enforcePlans(Date.now(), true)
      .catch((err) => app.log.error({ err }, 'plan enforcer start failed'))
  }

  function stopPlanEnforcer () {
    if (!planEnforcerRun) {
      return
    }
    clearTimeout(planEnforcerRun.timer)
    planEnforcerRun = null
    planByApplicationId.clear()
  }

  // A window's minimum: its winner's pods clamped to the hard limits, or the hard minimum when no
  // schedule covers it. `scheduleId` and its `source` null: the application's own minimum (a
  // schedule at or under it sets nothing).
  function getTimeWindowLimit (timeWindowWinner, { minPods: hardMinPods, maxPods: hardMaxPods }) {
    if (!timeWindowWinner || timeWindowWinner.pods <= hardMinPods) {
      return { minPods: hardMinPods, scheduleId: null, source: null }
    }
    const minPods = Math.min(timeWindowWinner.pods, hardMaxPods)
    return { minPods, scheduleId: timeWindowWinner.scheduleId, source: timeWindowWinner.source }
  }

  // For the live page: the minimum in force now, the schedule setting it (with its source; null: the application's
  // own minimum) and when it changes, then that next minimum. Resolved from the schedules, so any instance answers.
  // `endsAt` null and `next` null: nothing changes within the next 24 hours.
  async function getPlanNow (applicationId, now = Date.now()) {
    const currentTimeWindowStart = getClusterTimeWindowStart(now)
    const planEndTs = currentTimeWindowStart + PLAN_HOURS * HOUR_MS
    const [schedules, hardLimits] = await Promise.all([
      getPlanSchedules(applicationId, currentTimeWindowStart),
      app.getHardLimits(applicationId)
    ])
    let planStartTs = currentTimeWindowStart
    let timeWindowWinners = resolveTimeWindowWinners({
      schedules,
      rangeStartTs: planStartTs,
      rangeEndTs: planEndTs,
      timeWindowMinutes
    })
    const currentTimeWindowWinner = timeWindowWinners.get(currentTimeWindowStart)
    const currentLimit = getTimeWindowLimit(currentTimeWindowWinner, hardLimits)
    let nextLimit = null
    let timeWindowStart = getNextTimeWindowStart(currentTimeWindowStart)
    while (timeWindowStart < planEndTs) {
      // (windows moved off the resolved grid by a DST change: resolved again from there, as the
      // enforcer does)
      if ((timeWindowStart - planStartTs) % timeWindowMs !== 0) {
        planStartTs = timeWindowStart
        timeWindowWinners = resolveTimeWindowWinners({
          schedules,
          rangeStartTs: planStartTs,
          rangeEndTs: planEndTs,
          timeWindowMinutes
        })
      }
      const timeWindowLimit = getTimeWindowLimit(timeWindowWinners.get(timeWindowStart), hardLimits)
      const isLimitChanged = timeWindowLimit.scheduleId !== currentLimit.scheduleId ||
        timeWindowLimit.minPods !== currentLimit.minPods
      if (isLimitChanged) {
        nextLimit = { ...timeWindowLimit, startsAt: new Date(timeWindowStart) }
        break
      }
      timeWindowStart = getNextTimeWindowStart(timeWindowStart)
    }
    const currentEndingLimit = { ...currentLimit, endsAt: nextLimit?.startsAt ?? null }
    return { current: currentEndingLimit, next: nextLimit }
  }

  app.decorate('getTimeWindowStart', getClusterTimeWindowStart)
  app.decorate('getPlanNow', getPlanNow)
  app.decorate('startPlanEnforcer', startPlanEnforcer)
  app.decorate('stopPlanEnforcer', stopPlanEnforcer)
  app.decorate('updateApplicationPlan', updateApplicationPlan)
  app.decorate('enforceCurrentApplicationPlan', enforceCurrentApplicationPlan)
  app.addHook('onClose', async () => {
    isClosed = true
    stopPlanEnforcer()
  })
}, {
  name: 'plan-enforcer',
  dependencies: ['env', 'store', 'scale-config']
})

module.exports.getTimeWindowStart = getTimeWindowStart
module.exports.getNextTickTs = getNextTickTs
