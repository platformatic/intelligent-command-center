'use strict'

const fp = require('fastify-plugin')
const { DateTime } = require('luxon')
const { slotId } = require('../lib/ids')
const { localSlotOfDay } = require('../lib/time-slot-stats/time-slot')
const errors = require('../lib/errors')

// Owns the `suggestions` table — CANDIDATES and ACCEPTED alike, told apart by `status` — and the
// AUTHORITATIVE plan (`scheduled_slots`).
//
// A suggestion is a per-app recurring floor for one slot_of_day, named by its `identity`
// (uuidv5 of app + slot + scope keys). ACCEPT COPIES the candidate into a new 'active' row and
// leaves the candidate in place; CANCEL flips that active row to 'cancelled'. The candidate
// therefore survives the whole cycle — cancelling re-offers it at once, instead of leaving the
// user with nothing until the next nightly run.
//
// `scheduled_slots` IS what enforcement applies: the scheduler tick reads the row covering `now`
// and enforces its (already hard-clamped) value verbatim. The rebuild is therefore the SINGLE
// resolution site, and every floor-affecting mutation runs through `commitWithHorizonRebuild`
// so the mutation and the rebuilt plan commit in ONE transaction — or fail together (see
// docs/superpowers/specs/2026-07-21-authoritative-scheduled-slots-design.md).
module.exports = fp(async function (app) {
  const algorithmVersion = app.env.PLT_SCALER_ALGORITHM_VERSION
  if (algorithmVersion === 'v1') {
    app.log.info({ algorithmVersion }, '[Suggestions] Skipped - algorithm version is v1')
    return
  }

  // suggestion-resolver and occurrences both reach into the pattern-predictor's scope matching, so
  // they are only requirable in the commercial build.
  let occurrencesFor, localizeWhen, suggestionTitle, buildHorizonSlots, clampMin, proxyDayOf,
    scheduleFloors, renderWhen, scheduleOccurrences
  try {
    ;({ occurrencesFor } = require('../lib/pattern-predictor/occurrences'))
    ;({ localizeWhen } = require('../lib/pattern-predictor/local-when'))
    ;({ suggestionTitle } = require('../lib/pattern-predictor/suggestions'))
    ;({ buildHorizonSlots, clampMin } = require('../lib/pattern-predictor/horizon'))
    ;({ proxyDayOf } = require('../lib/pattern-predictor/cluster-calendar'))
    ;({ scheduleFloors } = require('../lib/custom-schedules/schedule-floors'))
    ;({ renderWhen } = require('../lib/custom-schedules/render-when'))
    ;({ scheduleOccurrences } = require('../lib/custom-schedules/occurrences'))
  } catch {
    throw new Error(
      'The pattern scaling algorithm is not available in the OSS version of ICC. ' +
      'Please set PLT_SCALER_ALGORITHM_VERSION to "v1" or upgrade to the commercial version.'
    )
  }

  const sql = app.platformatic.sql
  const db = app.platformatic.db
  const windowMs = Number(app.env.PLT_SCALER_TIME_WINDOW_MINUTES) * 60 * 1000
  const horizonDays = Number(app.env.PLT_SCALER_PATTERN_PREDICTION_DAYS)
  const occurrencesLimit = Number(app.env.PLT_SCALER_SUGGESTION_OCCURRENCES_LIMIT)
  const timezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const sugEntity = () => app.platformatic.entities.suggestion
  const sugSlotEntity = () => app.platformatic.entities.scheduledSlot

  // A date-only `until` ("YYYY-MM-DD") means end of that day in the CLUSTER calendar — the same
  // calendar the suggestion's rule lives in. A full timestamp is taken verbatim.
  function untilInstant (until) {
    if (!until) return null
    if (/^\d{4}-\d{2}-\d{2}$/.test(until)) {
      return DateTime.fromISO(until, { zone: timezone }).endOf('day').toJSDate()
    }
    return new Date(until)
  }

  // Everything EXCEPT `distribution` — that is the bulky per-day explainer and only goes out on
  // /details. Shipping it in the list would mean ~3 MB per dashboard load.
  const SUMMARY = ['id', 'identity', 'applicationId', 'slotOfDay', 'scopeKeys', 'status', 'value',
    'unclampedValue', 'details', 'until', 'acceptedAt', 'endedAt']

  // The open suggestions for an app — candidates and accepted together, distinguished by `status`.
  //
  // One row per (time window × effect combination): 24 windows a day by default, a handful of
  // combinations each — comfortably inside the sql-mapper's hard limit of 1000, which is what we
  // ask for. Only 5-minute *windows* (not the 5-minute ingest slots) could approach it.
  //
  // An ACCEPTED row SHADOWS its own freshly-regenerated candidate: the nightly run stores a new
  // 'suggested' row for the same identity (that is the drift data), but we do not surface it yet.
  // This rule lives here rather than in SQL — it is domain logic, not a query concern.
  app.decorate('listSuggestions', async (applicationId, clientTimezone = null) => {
    const rows = await sugEntity().find({
      fields: SUMMARY,
      where: { applicationId: { eq: applicationId }, status: { in: ['suggested', 'active'] } },
      orderBy: [{ field: 'slotOfDay', direction: 'asc' }],
      limit: 1000
    })
    const accepted = new Set(rows.filter((r) => r.status === 'active').map((r) => r.identity))
    const visible = rows.filter((r) => r.status === 'active' || !accepted.has(r.identity))
    // `value` is stored already clamped (see pattern-predictor's generation); the marker is
    // derived, so a legacy row with no recorded raw value simply never claims to be clamped.
    for (const r of visible) {
      if (r.unclampedValue != null && r.unclampedValue !== r.value) r.clamped = true
      // Legacy rows (accepted before titles existed) get their title derived here from the
      // structured fields — the card always renders `details.title` verbatim.
      if (!r.details?.title) {
        r.details = {
          ...r.details,
          title: suggestionTitle(r.scopeKeys, r.slotOfDay, windowMs / 60000)
        }
      }
      // The viewer-local "when" rendering, computed HERE (not in the frontend) so calendar/offset
      // rules stay server-side. Finished STRINGS the card shows verbatim, derived at read time
      // with the current offsets — never stored. whenLocal is present only when the viewer's
      // clock differs from the cluster's.
      if (clientTimezone) {
        const localized = localizeWhen(
          r.details?.when,
          r.slotOfDay,
          windowMs / 60000,
          timezone,
          clientTimezone
        )
        r.details = { ...r.details, when: localized.when }
        if (localized.whenLocal) r.details.whenLocal = localized.whenLocal
      }
    }
    for (const r of visible) r.source = 'algorithm'

    // Merge the user-created floors into the same feed, mapped to the suggestion summary shape.
    // No confidence/distribution/unclampedValue — user intent has no algorithm evidence, and the
    // clamp is applied (and visible) only in the plan rows.
    const schedules = await app.platformatic.entities.customSchedule.find({
      where: { applicationId: { eq: applicationId }, status: { eq: 'active' } },
      limit: 1000
    })
    for (const s of schedules) {
      visible.push({
        id: s.id,
        source: 'user',
        status: s.status,
        value: s.minPods,
        slotOfDay: localSlotOfDay(+new Date(s.dtstart), windowMs, timezone), // feed sort key
        until: null,
        acceptedAt: s.createdAt,
        endedAt: s.endedAt,
        details: {
          title: s.name || renderWhen(s),
          when: renderWhen(s)
        }
      })
    }
    return visible
  })

  // Accept COPIES the candidate into a new 'active' row and LEAVES THE CANDIDATE IN PLACE.
  //
  // It does not flip the candidate's status, because that would consume it: cancelling later would
  // leave a 'cancelled' row and nothing to offer, and the pattern could not be re-suggested until
  // the next nightly run. Keeping the candidate means cancel simply un-shadows it (listSuggestions
  // hides a candidate only while an active row shares its identity), so it is offered again
  // immediately.
  //
  // It also gets the converse right for free: if the last regeneration STOPPED producing this
  // pattern, the DELETE+INSERT removed the candidate, so cancelling correctly leaves nothing
  // behind.
  //
  // The accepted row is therefore an explicit SNAPSHOT — value/details/distribution are frozen by
  // the copy, not by a status that regeneration happens to skip.
  app.decorate('acceptSuggestion', async (id, { until = null } = {}) => {
    // `until` is honoured at slot granularity everywhere (the horizon excludes whole slots), so a
    // mid-slot expiry cannot be represented — reject it before anything is written.
    if (until != null) {
      const untilMs = +new Date(until)
      if (!Number.isFinite(untilMs) || untilMs % windowMs !== 0) {
        throw new errors.SUGGESTION_INVALID_UNTIL(until)
      }
    }

    const rows = await sugEntity().find({ where: { id: { eq: id } }, limit: 1 })
    const candidate = rows[0]
    if (!candidate || candidate.status !== 'suggested') throw new errors.SUGGESTION_NOT_FOUND(id)

    // The candidate survives accept, so it stays acceptable — reject a second accept explicitly
    // rather than letting it hit the `suggestions_one_active` index as a raw 500.
    const live = await sugEntity().find({
      where: { identity: { eq: candidate.identity }, status: { eq: 'active' } }, limit: 1
    })
    if (live.length > 0) throw new errors.SUGGESTION_ALREADY_ACCEPTED(candidate.identity)

    const saved = await app.commitWithHorizonRebuild(candidate.applicationId, (tx) =>
      sugEntity().save({
        input: {
          identity: candidate.identity,
          applicationId: candidate.applicationId,
          slotOfDay: candidate.slotOfDay,
          scopeKeys: candidate.scopeKeys,
          value: candidate.value,
          unclampedValue: candidate.unclampedValue,
          // The entity reads JSONB back as objects; save() does not re-serialize them.
          details: JSON.stringify(candidate.details),
          distribution: JSON.stringify(candidate.distribution ?? []),
          status: 'active',
          acceptedAt: new Date(),
          until: untilInstant(until),
          updatedAt: new Date()
        },
        tx
      }))
    return saved
  })

  // Cancel = a status flip on the ACCEPTED row; it stays as history. The days it covered fall back
  // to the next-most-specific accepted suggestion (or to no floor) — the rebuild works that out
  // simply by re-resolving over whatever is left. Its candidate, still sitting there, becomes
  // visible again.
  app.decorate('cancelSuggestion', async (id) => {
    const rows = await sugEntity().find({ where: { id: { eq: id } }, limit: 1 })
    const existing = rows[0]
    if (!existing || existing.status !== 'active') {
      // UNIFIED cancel: the feed mixes both sources under one endpoint — an id the suggestions
      // table doesn't own may be a custom schedule (cancelCustomSchedule throws NOT_FOUND if not).
      if (app.cancelCustomSchedule) return app.cancelCustomSchedule(id)
      throw new errors.SUGGESTION_NOT_FOUND(id)
    }
    await app.commitWithHorizonRebuild(existing.applicationId, (tx) =>
      sugEntity().save({
        input: {
          id,
          status: 'cancelled',
          endedAt: new Date(),
          updatedAt: new Date()
        },
        tx
      }))
    return { id, status: 'cancelled' }
  })

  // The drill-in: the slot ids to highlight on the calendar + the stored per-day redistribution.
  //
  // The occurrences are GENERATED from the scope keys — no slot-table access at all — which is
  // what keeps them current for an ACCEPTED suggestion. A stored id list would have frozen at
  // accept time: its future ids would all be in the past by now, and every occurrence since
  // accepting would be missing.
  app.decorate('getSuggestionDetails', async (id) => {
    const rows = await sugEntity().find({ where: { id: { eq: id } }, limit: 1 })
    const s = rows[0]
    if (!s) {
      // UNIFIED details: the feed mixes both sources — the id may be a custom schedule. Its
      // occurrences are generated from the RRULE; it has no distribution (no algorithm evidence).
      const sched = (await app.platformatic.entities.customSchedule.find({
        where: { id: { eq: id } }, limit: 1
      }))[0]
      if (!sched) throw new errors.SUGGESTION_NOT_FOUND(id)
      return {
        occurrences: scheduleOccurrences(sched, {
          applicationId: sched.applicationId,
          windowMs,
          now: Date.now(),
          pastLimit: occurrencesLimit,
          horizonDays
        }),
        distribution: []
      }
    }
    return {
      occurrences: occurrencesFor(
        { slotOfDay: s.slotOfDay, scopeKeys: s.scopeKeys },
        {
          applicationId: s.applicationId,
          windowMs,
          now: Date.now(),
          pastLimit: occurrencesLimit,
          horizonDays,
          timezone
        }
      ),
      distribution: s.distribution ?? []
    }
  })

  // App ids with at least one active suggestion — so the tick covers suggestion-only apps too.
  // Raw SQL: DISTINCT is not expressible through the entity API.
  app.decorate('listSuggestionApps', async () => {
    const res = await db.query(sql`
      SELECT DISTINCT application_id FROM suggestions WHERE status = 'active'`)
    return (res.rows || res || []).map((r) => r.application_id)
  })

  // Flip active → expired once past `until`, one app at a time through the choke point — the
  // status flip and the app's rebuilt plan commit together. Leader-gated; returns the app ids.
  app.decorate('expireDueSuggestions', async (now = Date.now()) => {
    const res = await db.query(sql`
      SELECT DISTINCT application_id FROM suggestions
      WHERE status = 'active' AND until IS NOT NULL AND until <= ${new Date(now)}`)
    const apps = (res.rows || res || []).map((r) => r.application_id)
    for (const applicationId of apps) {
      await app.commitWithHorizonRebuild(applicationId, (tx) => tx.query(sql`
        UPDATE suggestions SET status = 'expired', ended_at = ${new Date(now)}, updated_at = now()
        WHERE application_id = ${applicationId} AND status = 'active'
          AND until IS NOT NULL AND until <= ${new Date(now)}`), now)
    }
    return apps
  })

  // Rebuild one app's plan INSIDE the given transaction — the single resolution site. Active
  // suggestions → specificity → hard clamp (lib/pattern-predictor/horizon.js). Sparse: only
  // slots where a floor is in force get a row.
  //
  // The horizon starts TODAY, not tomorrow — accept a suggestion at 09:00 and today's remaining
  // slots are covered at once. Today's already-elapsed slots get a row like any other: the tick
  // only ever reads the row covering `now`, and the calendar only paints future slots.
  async function rebuildInTx (tx, applicationId, now) {
    const active = await sugEntity().find({
      fields: ['id', 'slotOfDay', 'scopeKeys', 'value', 'until'],
      where: { applicationId: { eq: applicationId }, status: { eq: 'active' } },
      limit: 1000,
      tx
    })
    const hardRows = await app.platformatic.entities.applicationScaleConfig.find({
      where: { applicationId: { eq: applicationId } },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 1,
      tx
    })

    const out = buildHorizonSlots({
      suggestions: active.map((r) => ({
        id: r.id,
        slotOfDay: r.slotOfDay,
        scopeKeys: r.scopeKeys,
        value: r.value,
        until: r.until
      })),
      hard: hardRows[0] ?? null,
      now,
      windowMs,
      horizonDays,
      timezone
    })

    // Second source: custom user schedules. Schedules ≻ suggestions — a schedule floor REPLACES
    // any suggestion floor on its slot (even a lower one). Same horizon range, same hard clamp.
    const activeSchedules = await app.platformatic.entities.customSchedule.find({
      where: { applicationId: { eq: applicationId }, status: { eq: 'active' } },
      limit: 1000,
      tx
    })
    const merged = new Map(out.map((r) => [r.slotStart, { ...r, scheduleId: null }]))
    if (activeSchedules.length > 0) {
      const todayMid = proxyDayOf(now, timezone)
      const hardMin = hardRows[0]?.minPods ?? null
      const hardMax = hardRows[0]?.maxPods ?? null
      const floors = scheduleFloors({
        schedules: activeSchedules,
        horizonStartMs: todayMid,
        horizonEndMs: todayMid + horizonDays * 24 * 60 * 60 * 1000,
        windowMs
      })
      for (const f of floors) {
        merged.set(f.slotStart, {
          // Same wall-clock slot index convention as the suggestion rows (see time-slot lib).
          slotOfDay: localSlotOfDay(f.slotStart, windowMs, timezone),
          slotStart: f.slotStart,
          slotEnd: f.slotEnd,
          unclampedValue: f.value,
          value: clampMin(f.value, hardMin, hardMax),
          suggestionId: null,
          scheduleId: f.scheduleId
        })
      }
    }
    const rows = [...merged.values()].sort((a, b) => a.slotStart - b.slotStart)

    await sugSlotEntity().delete({
      where: { applicationId: { eq: applicationId } },
      fields: ['id'],
      tx
    })
    for (let i = 0; i < rows.length; i += 500) {
      await sugSlotEntity().insert({
        inputs: rows.slice(i, i + 500).map((r) => ({
          // id is derived from (application_id, slot_start) — see lib/ids.js. The DB has no id
          // default, so a rebuild reproduces the SAME id for a slot instead of churning it.
          id: slotId('sched', applicationId, r.slotStart),
          applicationId,
          slotStart: new Date(r.slotStart),
          slotEnd: new Date(r.slotEnd),
          slotOfDay: r.slotOfDay,
          value: r.value,
          unclampedValue: r.unclampedValue,
          suggestionId: r.suggestionId ?? null,
          scheduleId: r.scheduleId ?? null
        })),
        tx
      })
    }
    return rows.length
  }

  // Post-commit, best-effort audit stamp (observability only — never fails the mutation).
  async function stampRebuildAudit (applicationId) {
    try {
      await app.updatePatternConfig(applicationId, {
        horizonRebuild: { lastSuccessAt: new Date().toISOString() }
      })
    } catch (err) {
      app.log.error({ err, applicationId }, 'horizon rebuild audit stamp failed')
    }
  }

  // THE choke point: every floor-affecting mutation runs through here — the mutation and the full
  // plan rebuild commit in ONE transaction, or fail together. db.tx pins one pool connection
  // (precedent: pattern-predictor's replaceCandidates), so readers — the tick included — see the
  // old plan until commit; there is no empty-plan window.
  app.decorate('commitWithHorizonRebuild', async (applicationId, mutate, now = Date.now()) => {
    let result
    let written
    await db.tx(async (tx) => {
      if (mutate) result = await mutate(tx)
      written = await rebuildInTx(tx, applicationId, now)
    })
    await stampRebuildAudit(applicationId)
    // A bare rebuild reports its row count (rebuildScheduledSlots' contract); a mutation's own
    // result wins when one ran.
    return mutate ? result : written
  })

  app.decorate('rebuildScheduledSlots', (applicationId, now = Date.now()) =>
    app.commitWithHorizonRebuild(applicationId, null, now))

  // Leader start + the nightly roll: rebuild every app that has a plan to build. Per-app failures
  // are logged and counted; any failure makes the call throw so the maintenance gate retries.
  app.decorate('rebuildAllScheduledSlots', async () => {
    let failures = 0
    for (const applicationId of await app.listSuggestionApps()) {
      try {
        await app.rebuildScheduledSlots(applicationId)
      } catch (err) {
        failures++
        app.log.error({ err, applicationId }, 'horizon rebuild failed')
      }
    }
    if (failures > 0) throw new Error(`horizon rebuild failed for ${failures} application(s)`)
  })

  // The resolved plan for the UI, bounded by the [from, to] window the caller passes (the
  // sparse horizon, never the whole table — at most horizonDays × slots ≪ the 5000 cap).
  app.decorate('getScheduledSlots', (applicationId, fromMs, toMs) =>
    sugSlotEntity().find({
      fields: ['slotStart', 'slotEnd', 'slotOfDay', 'value', 'unclampedValue', 'suggestionId'],
      where: {
        applicationId: { eq: applicationId },
        slotStart: { gte: new Date(fromMs), lte: new Date(toMs) }
      },
      orderBy: [{ field: 'slotStart', direction: 'asc' }],
      limit: 5000
    }))
}, {
  name: 'suggestions',
  dependencies: ['env', 'store', 'pattern-config']
})
