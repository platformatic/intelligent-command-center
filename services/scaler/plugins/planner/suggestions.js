'use strict'

const fp = require('fastify-plugin')
const { DateTime, IANAZone } = require('luxon')
const { getSuggestionId } = require('../../lib/ids')
const { formatSuggestionWhen } = require('./suggestion-formatting')
const errors = require('../../lib/errors')

module.exports = fp(async function (app) {
  const algorithmVersion = app.env.PLT_SCALER_ALGORITHM_VERSION
  if (algorithmVersion === 'v1') {
    app.log.info({ algorithmVersion }, '[Suggestions] Skipped - algorithm version is v1')
    return
  }

  let patternPredictor
  try {
    patternPredictor = require('../../lib/pattern-predictor')
  } catch {
    throw new Error(
      'The pattern scaling algorithm is not available in the OSS version of ICC. ' +
      'Please set PLT_SCALER_ALGORITHM_VERSION to "v1" or upgrade to the commercial version.'
    )
  }

  const { getSuggestionOccurrences, buildPatternSchedule } = patternPredictor

  const { sql, db, entities } = app.platformatic
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const timeWindowDurationMs = timeWindowMinutes * 60 * 1000
  const predictionHorizonDays = app.env.PLT_SCALER_PATTERN_PREDICTION_DAYS
  const suggestionOccurrencesLimit = app.env.PLT_SCALER_SUGGESTION_OCCURRENCES_LIMIT
  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const suggestionEntity = entities.suggestion
  const scheduleEntity = entities.schedule

  app.decorate('getSuggestions', async (applicationId, clientTimezone = null, now = Date.now()) => {
    if (clientTimezone != null && !IANAZone.isValidZone(clientTimezone)) {
      throw new errors.INVALID_CLIENT_TIMEZONE(clientTimezone)
    }

    const nowDate = new Date(now)
    const [suggestionEntities, acceptedSuggestionEntities] = await Promise.all([
      suggestionEntity.find({
        fields: ['id', 'identity', 'name', 'timeWindowNumber', 'minPods', 'status', 'details'],
        where: {
          applicationId: { eq: applicationId },
          status: { eq: 'suggested' }
        },
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        paginate: false
      }),
      suggestionEntity.find({
        fields: ['id', 'identity', 'name', 'timeWindowNumber', 'minPods', 'status', 'expiresAt'],
        where: {
          applicationId: { eq: applicationId },
          status: { eq: 'active' },
          or: [
            { expiresAt: { eq: null } },
            { expiresAt: { gt: nowDate } }
          ]
        },
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        paginate: false
      })
    ])

    const acceptedSuggestionIdentities = new Set()
    for (const acceptedSuggestion of acceptedSuggestionEntities) {
      acceptedSuggestionIdentities.add(acceptedSuggestion.identity)
    }

    const suggestions = []
    for (const suggestion of suggestionEntities) {
      if (acceptedSuggestionIdentities.has(suggestion.identity)) continue

      if (clientTimezone) {
        const { when, whenLocal } = formatSuggestionWhen(
          suggestion.details.when,
          suggestion.timeWindowNumber,
          timeWindowMinutes,
          clusterTimezone,
          clientTimezone
        )
        suggestion.details.when = when
        suggestion.details.whenLocal = whenLocal
      }

      suggestions.push(suggestion)
    }

    suggestions.sort((s1, s2) => {
      const firstConfidence = s1.details.confidence ?? 0
      const secondConfidence = s2.details.confidence ?? 0
      const confidenceDifference = secondConfidence - firstConfidence
      if (confidenceDifference !== 0) {
        return confidenceDifference
      }
      return s1.timeWindowNumber - s2.timeWindowNumber
    })

    acceptedSuggestionEntities.sort((s1, s2) => {
      return s1.timeWindowNumber - s2.timeWindowNumber
    })

    return { suggestions, acceptedSuggestions: acceptedSuggestionEntities }
  })

  async function getSuggestionWithLock (applicationId, suggestionId, tx) {
    const suggestions = await tx.query(sql`
      SELECT
        suggestion.identity,
        suggestion.name,
        suggestion.time_window_number AS "timeWindowNumber",
        suggestion.min_pods AS "minPods",
        suggestion.unclamped_min_pods AS "unclampedMinPods",
        suggestion.scope_keys AS "scopeKeys",
        suggestion.details,
        suggestion.distribution
      FROM suggestions AS suggestion
      WHERE suggestion.application_id = ${applicationId}
        AND suggestion.id = ${suggestionId}
        AND suggestion.status = 'suggested'
      LIMIT 1
      FOR UPDATE OF suggestion
    `)
    return suggestions[0] ?? null
  }

  app.decorate('getSuggestionDetails', async (
    applicationId,
    suggestionId,
    now = Date.now()
  ) => {
    const suggestions = await db.query(sql`
      SELECT
        suggestion.time_window_number AS "timeWindowNumber",
        suggestion.scope_keys AS "scopeKeys",
        suggestion.details,
        suggestion.distribution
      FROM suggestions AS suggestion
      WHERE suggestion.application_id = ${applicationId}
        AND suggestion.id = ${suggestionId}
      LIMIT 1
    `)
    const suggestion = suggestions[0]
    if (!suggestion) throw new errors.SUGGESTION_NOT_FOUND(suggestionId)

    const suggestionPattern = {
      slotOfDay: suggestion.timeWindowNumber,
      scopeKeys: suggestion.scopeKeys
    }
    const occurrences = getSuggestionOccurrences(suggestionPattern, {
      applicationId,
      windowMs: timeWindowDurationMs,
      now,
      pastLimit: suggestionOccurrencesLimit,
      horizonDays: predictionHorizonDays,
      timezone: clusterTimezone
    })
    // `distribution` is the per-day redistribution the drill-in plots: for each of the most recent
    // firing days, the baseline level and the deltas that fired on it. `effects` is the legend those
    // rows point into by id — it is what says whether a delta belongs to THIS suggestion
    // (`included`) or is a co-firing extra that happens to land on one of its days.
    return {
      occurrences,
      distribution: suggestion.distribution ?? [],
      effects: suggestion.details?.effects ?? []
    }
  })

  function parseSuggestionExpiresAt (expiresAt) {
    if (!expiresAt) return null
    if (/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
      return DateTime.fromISO(expiresAt, { zone: clusterTimezone })
        .endOf('day')
        .toJSDate()
    }
    return new Date(expiresAt)
  }

  function validateSuggestionExpiresAt (expiresAt) {
    if (expiresAt == null) return

    const expiresAtTs = new Date(expiresAt).getTime()
    const isTimeWindowBoundary = expiresAtTs % timeWindowDurationMs === 0
    if (!Number.isFinite(expiresAtTs) || !isTimeWindowBoundary) {
      throw new errors.SUGGESTION_INVALID_EXPIRES_AT(expiresAt)
    }
  }

  async function hasUsableAcceptedSuggestion (
    applicationId,
    suggestionIdentity,
    now,
    tx
  ) {
    const acceptedSuggestions = await tx.query(sql`
      SELECT 1
      FROM suggestions AS accepted_suggestion
      WHERE accepted_suggestion.application_id = ${applicationId}
        AND accepted_suggestion.identity = ${suggestionIdentity}
        AND accepted_suggestion.status = 'active'
        AND (
          accepted_suggestion.expires_at IS NULL
          OR accepted_suggestion.expires_at > ${new Date(now)}
        )
      LIMIT 1
    `)
    return acceptedSuggestions.length > 0
  }

  app.decorate('acceptSuggestion', async (
    applicationId,
    suggestionId,
    { expiresAt: requestedExpiresAt = null } = {}
  ) => {
    validateSuggestionExpiresAt(requestedExpiresAt)

    const now = Date.now()
    const acceptedAt = new Date(now)
    const expiresAt = parseSuggestionExpiresAt(requestedExpiresAt)
    const acceptedSuggestion = await db.tx(async (tx) => {
      const suggestion = await getSuggestionWithLock(
        applicationId,
        suggestionId,
        tx
      )
      if (!suggestion) {
        throw new errors.SUGGESTION_NOT_FOUND(suggestionId)
      }

      const hasAcceptedSuggestion = await hasUsableAcceptedSuggestion(
        applicationId,
        suggestion.identity,
        now,
        tx
      )
      if (hasAcceptedSuggestion) {
        throw new errors.SUGGESTION_ALREADY_ACCEPTED(suggestion.identity)
      }

      const patternSchedule = buildPatternSchedule({
        slotOfDay: suggestion.timeWindowNumber,
        scopeKeys: suggestion.scopeKeys,
        value: suggestion.minPods,
        distribution: suggestion.distribution
      }, {
        timeWindowMinutes,
        timezone: clusterTimezone
      })
      const acceptedSchedule = await scheduleEntity.save({
        input: {
          ...patternSchedule,
          applicationId,
          expiresAt,
          isActive: true
        },
        tx
      })

      const distribution = suggestion.distribution ?? []
      const acceptedSuggestion = await suggestionEntity.save({
        input: {
          scheduleId: acceptedSchedule.id,
          identity: suggestion.identity,
          applicationId,
          name: suggestion.name,
          timeWindowNumber: suggestion.timeWindowNumber,
          scopeKeys: suggestion.scopeKeys,
          minPods: suggestion.minPods,
          unclampedMinPods: suggestion.unclampedMinPods,
          details: JSON.stringify(suggestion.details),
          distribution: JSON.stringify(distribution),
          status: 'active',
          expiresAt,
          acceptedAt,
          updatedAt: acceptedAt
        },
        tx
      })

      return { id: acceptedSuggestion.id }
    })

    app.updateAppScheduledSlots(applicationId)
      .catch((err) => app.log.error(
        { err, applicationId },
        'scheduled slots update failed'
      ))

    return acceptedSuggestion
  })

  app.decorate('cancelSuggestion', async (applicationId, suggestionId) => {
    const now = Date.now()
    const endedAt = new Date(now)
    const cancelledSuggestion = await db.tx(async (tx) => {
      const suggestionEntities = await suggestionEntity.find({
        fields: ['scheduleId', 'status'],
        where: {
          applicationId: { eq: applicationId },
          id: { eq: suggestionId }
        },
        limit: 1,
        tx
      })
      const suggestion = suggestionEntities[0]
      if (!suggestion || suggestion.status !== 'active') {
        throw new errors.SUGGESTION_NOT_FOUND(suggestionId)
      }

      await suggestionEntity.save({
        input: {
          id: suggestionId,
          status: 'cancelled',
          endedAt,
          updatedAt: endedAt
        },
        tx
      })
      await scheduleEntity.save({
        input: {
          id: suggestion.scheduleId,
          isActive: false,
          updatedAt: endedAt
        },
        tx
      })

      return { id: suggestionId, status: 'cancelled' }
    })

    app.updateAppScheduledSlots(applicationId)
      .catch((err) => app.log.error(
        { err, applicationId },
        'scheduled slots update failed'
      ))
    return cancelledSuggestion
  })

  app.decorate('replaceAppTimeWindowSuggestions', async (
    applicationId,
    timeWindowNumber,
    suggestions
  ) => {
    await db.tx(async (tx) => {
      await suggestionEntity.delete({
        where: {
          applicationId: { eq: applicationId },
          timeWindowNumber: { eq: timeWindowNumber },
          status: { eq: 'suggested' }
        },
        fields: ['id'],
        tx
      })

      for (const suggestion of suggestions) {
        const suggestionInput = {
          id: getSuggestionId(applicationId, suggestion.identity),
          identity: suggestion.identity,
          applicationId,
          name: suggestion.details.title,
          timeWindowNumber: suggestion.slotOfDay,
          scopeKeys: suggestion.scopeKeys,
          status: 'suggested',
          minPods: suggestion.value,
          unclampedMinPods: suggestion.unclampedValue,
          details: suggestion.details,
          distribution: suggestion.distribution
        }
        await suggestionEntity.insert({ inputs: [suggestionInput], tx })
      }
    })
  })
}, {
  name: 'suggestions',
  dependencies: ['env', 'scheduler']
})
