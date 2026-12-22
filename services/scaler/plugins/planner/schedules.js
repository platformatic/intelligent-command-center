'use strict'

const fp = require('fastify-plugin')
const { buildScheduleRow, formatSchedule } = require('./schedule-rows')
const errors = require('../../lib/errors')
const { getSchedulesInForceWhere, lockApplicationPlanner } = require('./utils')
const { getScheduleName, getUniqueName } = require('./schedule-name')
const {
  getPlacedPosition,
  buildReSortedPriorities,
  buildSuggestionsUnderUserPriorities
} = require('../../lib/planner/schedule-priorities')

const { getTagColor } = require('./tag-color')

// The longest day an `order` lists (`from`–`to`)
const MAX_ORDER_RANGE_MS = 2 * 24 * 60 * 60 * 1000

// The one way schedules change: a list of operations (create, patch, delete, order) applied in one
// transaction, all or nothing. A patch updates the schedule in place (the past keeps its own pods
// in applied_limits); a delete stops it at the start of the current time window. The priorities'
// rules (where a new schedule goes, a priority list's order) are
// lib/planner/schedule-priorities.js's.
// Afterwards the plan enforcer updates the application's plan.
//
// Applied suggestions (source 'suggestion') are out of a deploy's reach, as if they did not exist;
// while the application's suggestions are auto-applied, they are auto-apply's own: a user may not
// change, delete or reorder them, and they stay under all the user's own schedules (an internal
// `prioritize-suggestions` operation ends the user's batch and each auto-apply's, and an `order`
// re-sorts them so first)
// (`scheduleAccess`: { isDeploy, areSuggestionsLocked }).
module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  const { db, sql, entities } = app.platformatic
  const clusterTimeZone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const planConfig = { clusterTimeZone, timeWindowMinutes }

  const scheduleEntityFields = [
    'id',
    'name',
    'timeZone',
    'start',
    'durationMinutes',
    'recurrence',
    'pods',
    'position',
    'source'
  ]

  async function getScheduleInForce (applicationId, scheduleId, now, tx) {
    const [scheduleInForce] = await entities.schedule.find({
      fields: scheduleEntityFields,
      where: {
        id: { eq: scheduleId },
        applicationId: { eq: applicationId },
        ...getSchedulesInForceWhere(now)
      },
      tx
    })
    if (!scheduleInForce) {
      throw new errors.SCHEDULE_NOT_FOUND(scheduleId)
    }
    return scheduleInForce
  }

  function validateScheduleEditable (scheduleInForce, scheduleAccess) {
    if (scheduleInForce.source !== 'suggestion') return
    if (scheduleAccess.isDeploy) {
      throw new errors.SCHEDULE_NOT_FOUND(scheduleInForce.id)
    }
    if (scheduleAccess.areSuggestionsLocked) {
      throw new errors.APPLIED_SUGGESTION_LOCKED(scheduleInForce.id)
    }
  }

  // The names of the application's schedules in force but `exceptScheduleId`'s
  async function getTakenNames (applicationId, exceptScheduleId, now, tx) {
    const schedulesInForce = await entities.schedule.find({
      fields: ['id', 'name'],
      where: { applicationId: { eq: applicationId }, ...getSchedulesInForceWhere(now) },
      paginate: false,
      tx
    })
    const takenNames = []
    for (const { id, name } of schedulesInForce) {
      if (id !== exceptScheduleId) {
        takenNames.push(name)
      }
    }
    return takenNames
  }

  // A schedule with no name (a deploy's that left it out): one generated from its days and hours,
  // unique. A named one keeps its name, a patch changing its hours too
  async function nameScheduleRow (applicationId, scheduleRow, scheduleId, now, tx) {
    if (scheduleRow.name) {
      return scheduleRow
    }
    const takenNames = await getTakenNames(applicationId, scheduleId, now, tx)
    return { ...scheduleRow, name: getUniqueName(getScheduleName(scheduleRow), takenNames) }
  }

  // (a schedule with no occurrence left would never be enforced nor drawn)
  function validateScheduleRowNotEnded (scheduleRow, now) {
    if (scheduleRow.endsAt !== null && scheduleRow.endsAt.getTime() <= now) {
      throw new errors.SCHEDULE_ENDED(scheduleRow.endsAt.toISOString())
    }
  }

  // The schedule's tags set to `tagNames` (undefined: kept): each one the application has, whatever its case, or
  // a new one of its own
  async function setScheduleTags (applicationId, scheduleId, tagNames, tx) {
    if (tagNames === undefined) {
      return
    }
    await entities.scheduleTag.delete({
      where: { scheduleId: { eq: scheduleId } },
      fields: ['tagId'],
      tx
    })
    const uniqueNames = [...new Map(tagNames.map((name) => [name.trim().toLowerCase(), name.trim()])).values()]
      .filter((name) => name !== '')
    for (const name of uniqueNames) {
      const [tag] = await tx.query(sql`
        INSERT INTO tags (application_id, name, color) VALUES (${applicationId}, ${name}, ${getTagColor(name)})
        ON CONFLICT (application_id, lower(name)) DO UPDATE SET name = tags.name
        RETURNING id
      `)
      const scheduleTag = { scheduleId, tagId: tag.id }
      await entities.scheduleTag.save({ input: scheduleTag, fields: ['tagId'], tx })
    }
  }

  // The public API (a deploy) is refused pods outside the application's hard limits; the UI saves
  // any, the plan enforcer clamps them
  app.decorate('validateSchedulePods', async (applicationId, pods) => {
    const { minPods: hardMinPods, maxPods: hardMaxPods } = await app.getHardLimits(applicationId)
    if (pods < hardMinPods || pods > hardMaxPods) {
      throw new errors.SCHEDULE_PODS_OUT_OF_LIMITS(pods, hardMinPods, hardMaxPods)
    }
  })

  // `placement`: where it goes in the priorities (schedule-priorities.js getPlacedPosition), by its
  // pods when left out; a deploy's, through the API, at the top, as one drawn in the UI
  async function createSchedule (applicationId, schedule, placement, now, tx, scheduleAccess) {
    const builtScheduleRow = buildScheduleRow(schedule, planConfig)
    validateScheduleRowNotEnded(builtScheduleRow, now)
    const scheduleRow = await nameScheduleRow(applicationId, builtScheduleRow, null, now, tx)
    // (where it came from: a suggestion applied, or set by a user or a deploy)
    const source = schedule.source ?? 'user'
    const resolvedPlacement = scheduleAccess.isDeploy ? 'top' : placement ?? 'pods'
    const position = await reservePosition(applicationId, scheduleRow, resolvedPlacement, now, tx)
    const savedSchedule = await entities.schedule.save({
      input: { applicationId, position, source, ...scheduleRow },
      fields: ['id'],
      tx
    })
    await setScheduleTags(applicationId, savedSchedule.id, schedule.tags, tx)
    return savedSchedule.id
  }

  // The application's schedules in force, as the priorities' rules read them
  function getPrioritizedSchedules (applicationId, now, tx) {
    return entities.schedule.find({
      fields: scheduleEntityFields,
      where: { applicationId: { eq: applicationId }, ...getSchedulesInForceWhere(now) },
      paginate: false,
      tx
    })
  }

  // → a new schedule's place in the priorities, by its `placement`; the ones from there down moved
  // one lower to make room
  async function reservePosition (applicationId, scheduleRow, placement, now, tx) {
    const prioritizedSchedules = await getPrioritizedSchedules(applicationId, now, tx)
    const underScheduleId = placement.under
    const isUnderScheduleMissing = underScheduleId !== undefined &&
      !prioritizedSchedules.some(({ id }) => id === underScheduleId)
    if (isUnderScheduleMissing) {
      throw new errors.SCHEDULE_NOT_FOUND(underScheduleId)
    }
    const position = getPlacedPosition(prioritizedSchedules, scheduleRow, placement)
    await tx.query(sql`
      UPDATE schedules SET position = position + 1 WHERE application_id = ${applicationId} AND position >= ${position}
    `)
    return position
  }

  // A schedule moved to the top of the priorities, the ones over it one lower
  async function moveScheduleToTop (applicationId, scheduleInForce, tx) {
    await tx.query(sql`
      UPDATE schedules
      SET position = CASE WHEN id = ${scheduleInForce.id} THEN 1 ELSE position + 1 END
      WHERE application_id = ${applicationId}
        AND (id = ${scheduleInForce.id} OR position < ${scheduleInForce.position})
    `)
  }

  // The UI's order, a priority list's: the priorities re-sorted to it (schedule-priorities.js
  // buildReSortedPriorities, the list's day from `from` to `to`), refused when it would change who
  // wins on other days; "$<index>": the one made by that operation of the batch
  // (`createdIdByIndex`)
  async function orderSchedules (
    applicationId,
    orderOperation,
    createdIdByIndex,
    now,
    tx,
    scheduleAccess
  ) {
    const priorityDayStartTs = Date.parse(orderOperation.from)
    const priorityDayEndTs = Date.parse(orderOperation.to)
    if (priorityDayEndTs <= priorityDayStartTs) {
      throw new errors.SCHEDULES_ORDER_INVALID_RANGE(orderOperation.to, orderOperation.from)
    }
    // (the UI lists one day; a longer range only costs the re-sort, under the planner lock)
    if (priorityDayEndTs - priorityDayStartTs > MAX_ORDER_RANGE_MS) {
      throw new errors.SCHEDULES_ORDER_RANGE_TOO_LONG(orderOperation.from, orderOperation.to)
    }
    const scheduleIds = orderOperation.ids.map((id) => {
      if (!id.startsWith('$')) {
        return id
      }
      const createdId = createdIdByIndex.get(Number(id.slice(1)))
      if (!createdId) {
        throw new errors.SCHEDULE_NOT_FOUND(id)
      }
      return createdId
    })
    // (auto-applied: re-sorted with the applied suggestions under all the user's own, as the batch
    // ends, so one this batch's create put under a hidden applied suggestion is not held there)
    if (scheduleAccess.areSuggestionsLocked) {
      await prioritizeSuggestionsUnderUser(applicationId, now, tx)
    }
    const prioritizedSchedules = await getPrioritizedSchedules(applicationId, now, tx)
    const scheduleInForceById = new Map(prioritizedSchedules.map((schedule) => {
      return [schedule.id, schedule]
    }))
    const createdScheduleIds = new Set(createdIdByIndex.values())
    for (const scheduleId of scheduleIds) {
      const scheduleInForce = scheduleInForceById.get(scheduleId)
      if (!scheduleInForce) {
        throw new errors.SCHEDULE_NOT_FOUND(scheduleId)
      }
      // (the re-sort keeps the order of the schedules not in the list where they meet: an applied
      // suggestion, but one this batch makes, is moved only by being in it)
      const isAppliedSuggestion = scheduleInForce.source === 'suggestion' &&
        !createdScheduleIds.has(scheduleId)
      if (isAppliedSuggestion && scheduleAccess.areSuggestionsLocked) {
        throw new errors.APPLIED_SUGGESTIONS_ORDER_LOCKED()
      }
    }
    const reSortedIds = buildReSortedPriorities({
      prioritizedSchedules,
      orderedIds: scheduleIds,
      priorityDayStartTs,
      priorityDayEndTs,
      nowTs: now
    })
    if (!reSortedIds) {
      throw new errors.SCHEDULES_ORDER_CONFLICT()
    }
    await savePriorityOrder(applicationId, reSortedIds, tx)
  }

  // Every applied suggestion moved under all the user's own (schedule-priorities.js
  // buildSuggestionsUnderUserPriorities), as kept while they are auto-applied; nothing saved when
  // they already are
  async function prioritizeSuggestionsUnderUser (applicationId, now, tx) {
    const prioritizedSchedules = await getPrioritizedSchedules(applicationId, now, tx)
    const prioritizedIds = buildSuggestionsUnderUserPriorities(prioritizedSchedules)
    if (prioritizedIds) {
      await savePriorityOrder(applicationId, prioritizedIds, tx)
    }
  }

  // The schedules in force (`orderedIds`, top first) put in that order among the places they hold
  async function savePriorityOrder (applicationId, orderedIds, tx) {
    await tx.query(sql`
      WITH wanted AS (
        SELECT id, ord FROM unnest(${orderedIds}::uuid[]) WITH ORDINALITY AS t(id, ord)
      ), slots AS (
        SELECT position, row_number() OVER (ORDER BY position) AS ord
        FROM schedules WHERE application_id = ${applicationId} AND id = ANY(${orderedIds}::uuid[])
      )
      UPDATE schedules SET position = slots.position
      FROM wanted JOIN slots USING (ord)
      WHERE schedules.id = wanted.id
    `)
  }

  // `placement` 'top': moved to the top (an applied suggestion made the user's own, as one drawn);
  // left out: its place kept
  async function patchSchedule (
    applicationId,
    { id: scheduleId, changes: scheduleChanges, placement },
    now,
    tx,
    scheduleAccess
  ) {
    const scheduleInForce = await getScheduleInForce(applicationId, scheduleId, now, tx)
    validateScheduleEditable(scheduleInForce, scheduleAccess)
    // (an applied suggestion changed by the user: theirs, the UI says so)
    const source = scheduleChanges.source ?? scheduleInForce.source
    const changedSchedule = { ...formatSchedule(scheduleInForce), ...scheduleChanges }
    const builtScheduleRow = buildScheduleRow(changedSchedule, planConfig)
    validateScheduleRowNotEnded(builtScheduleRow, now)
    const scheduleRow = await nameScheduleRow(applicationId, builtScheduleRow, scheduleId, now, tx)
    await entities.schedule.save({
      input: { id: scheduleId, source, ...scheduleRow },
      fields: ['id'],
      tx
    })
    await setScheduleTags(applicationId, scheduleId, scheduleChanges.tags, tx)
    if (placement === 'top') {
      await moveScheduleToTop(applicationId, scheduleInForce, tx)
    }
  }

  async function deleteSchedule (applicationId, scheduleId, now, tx, scheduleAccess) {
    const scheduleInForce = await getScheduleInForce(applicationId, scheduleId, now, tx)
    validateScheduleEditable(scheduleInForce, scheduleAccess)
    const endsAt = new Date(app.getTimeWindowStart(now))
    await entities.schedule.save({ input: { id: scheduleId, endsAt }, fields: ['id'], tx })
  }

  // → the ids of the schedules its creates made, in their order
  async function applyScheduleOperations (
    applicationId,
    scheduleOperations,
    now,
    tx,
    scheduleAccess
  ) {
    const createdIdByIndex = new Map()
    for (const [index, scheduleOperation] of scheduleOperations.entries()) {
      try {
        if (scheduleOperation.op === 'create') {
          const { schedule, placement } = scheduleOperation
          const createdId = await createSchedule(
            applicationId,
            schedule,
            placement,
            now,
            tx,
            scheduleAccess
          )
          createdIdByIndex.set(index, createdId)
        } else if (scheduleOperation.op === 'order') {
          await orderSchedules(
            applicationId,
            scheduleOperation,
            createdIdByIndex,
            now,
            tx,
            scheduleAccess
          )
        } else if (scheduleOperation.op === 'patch') {
          await patchSchedule(applicationId, scheduleOperation, now, tx, scheduleAccess)
        } else if (scheduleOperation.op === 'prioritize-suggestions') {
          await prioritizeSuggestionsUnderUser(applicationId, now, tx)
        } else {
          await deleteSchedule(applicationId, scheduleOperation.id, now, tx, scheduleAccess)
        }
      } catch (err) {
        // Keeps the error's code and status; only names the failing operation.
        err.message = `operation ${index}: ${err.message}`
        throw err
      }
    }
    return [...createdIdByIndex.values()]
  }

  // A user's or a deploy's (`isDeploy`: the public API) batch. → the ids of the schedules its
  // creates made, in their order
  app.decorate('saveScheduleOperations', async (
    applicationId,
    scheduleOperations,
    { isDeploy = false, now = Date.now() } = {}
  ) => {
    const createdScheduleIds = await db.tx(async (tx) => {
      await lockApplicationPlanner(applicationId, tx, sql)
      // (a settings save takes its own lock, not this one: a batch may still act on the setting a
      // save at the same time replaces; the auto-apply that save starts waits for this lock)
      const { planner: plannerSettings } = await app.getApplicationSettings(applicationId, tx)
      const scheduleAccess = {
        isDeploy,
        areSuggestionsLocked: plannerSettings.autoApplySuggestions
      }
      // (while auto-applied, applied suggestions stay under all the user's own: what the batch
      // saves goes over them)
      const lockedScheduleOperations = scheduleAccess.areSuggestionsLocked
        ? [...scheduleOperations, { op: 'prioritize-suggestions' }]
        : scheduleOperations
      return applyScheduleOperations(
        applicationId,
        lockedScheduleOperations,
        now,
        tx,
        scheduleAccess
      )
    })
    // Put in force apart from the save, not waited for (pods resized by the machinist, however slow);
    // never rejects: a failure is logged and the next tick enforces the saved schedules
    app.updateApplicationPlan(applicationId)
    return createdScheduleIds
  })

  // A batch built from the application's schedules in force, read under the batch's own lock: a
  // write at the same time waits, so the batch never acts on schedules it did not see.
  // `buildScheduleOperations`: (schedules in force (without their tags), the batch's `tx`) → the
  // batch, or a promise of it; an empty one saves nothing; it changes applied suggestions freely
  // (auto-apply's, a seed's). → the ids of the schedules its creates made
  app.decorate('saveBuiltScheduleOperations', async (
    applicationId,
    buildScheduleOperations,
    now = Date.now()
  ) => {
    const createdScheduleIds = await db.tx(async (tx) => {
      await lockApplicationPlanner(applicationId, tx, sql)
      const schedulesInForce = await findSchedulesWithoutTagNames(
        applicationId,
        getSchedulesInForceWhere(now),
        tx
      )
      const scheduleOperations = await buildScheduleOperations(schedulesInForce, tx)
      if (scheduleOperations.length === 0) {
        return null
      }
      const scheduleAccess = { isDeploy: false, areSuggestionsLocked: false }
      return applyScheduleOperations(applicationId, scheduleOperations, now, tx, scheduleAccess)
    })
    if (createdScheduleIds === null) {
      return []
    }
    // (as saveScheduleOperations)
    app.updateApplicationPlan(applicationId)
    return createdScheduleIds
  })

  // Each schedule's tags' names, in name order
  async function getTagNamesByScheduleId (scheduleIds) {
    if (scheduleIds.length === 0) {
      return new Map()
    }
    const tagRows = await db.query(sql`
      SELECT schedule_tags.schedule_id AS "scheduleId", tags.name
      FROM schedule_tags JOIN tags ON tags.id = schedule_tags.tag_id
      WHERE schedule_tags.schedule_id IN (${sql.join(scheduleIds.map((scheduleId) => sql`${scheduleId}`), sql`, `)})
      ORDER BY lower(tags.name)
    `)
    const tagNamesByScheduleId = new Map()
    for (const { scheduleId, name } of tagRows) {
      tagNamesByScheduleId.set(scheduleId, [...(tagNamesByScheduleId.get(scheduleId) ?? []), name])
    }
    return tagNamesByScheduleId
  }

  // The application's schedules matching `where`, in the API's shape without their tags
  async function findSchedulesWithoutTagNames (applicationId, where, tx) {
    const scheduleRows = await entities.schedule.find({
      fields: scheduleEntityFields,
      where: { applicationId: { eq: applicationId }, ...where },
      orderBy: [{ field: 'createdAt', direction: 'asc' }],
      paginate: false,
      tx
    })
    return scheduleRows.map(formatSchedule)
  }

  // The application's schedules matching `where`, in the API's shape.
  async function findSchedules (applicationId, where) {
    const schedules = await findSchedulesWithoutTagNames(applicationId, where)
    const tagNamesByScheduleId = await getTagNamesByScheduleId(schedules.map(({ id }) => id))
    return schedules.map((schedule) => {
      const scheduleTags = tagNamesByScheduleId.get(schedule.id) ?? []
      return { ...schedule, tags: scheduleTags }
    })
  }

  // The schedules in force now and to come; `source`: only those from it
  app.decorate('getSchedulesInForce', async (applicationId, { source } = {}) => {
    const sourceWhere = source ? { source: { eq: source } } : {}
    return findSchedules(applicationId, { ...getSchedulesInForceWhere(Date.now()), ...sourceWhere })
  })

  // One schedule, an ended one too.
  app.decorate('getSchedule', async (applicationId, scheduleId) => {
    const [schedule] = await findSchedules(applicationId, { id: { eq: scheduleId } })
    if (!schedule) {
      throw new errors.SCHEDULE_NOT_FOUND(scheduleId)
    }
    return schedule
  })
}, {
  name: 'schedules',
  dependencies: ['env', 'plan-enforcer', 'scale-config', 'application-settings']
})
