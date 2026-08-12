'use strict'

const fp = require('fastify-plugin')
const { DateTime, IANAZone } = require('luxon')
const { RRule } = require('rrule')
const { USER_SCHEDULE_PRIORITY } = require('../../lib/scheduler/priorities')
const {
  MAX_RRULE_OCCURRENCES,
  getScheduleExpiresAt,
  getScheduleOccurrenceIds,
  parseRrule
} = require('../../lib/scheduler/schedule-occurrences')
const errors = require('../../lib/errors')

const MINUTES_PER_DAY = 24 * 60

function isTimeWindowBoundary (timestamp, timezone, timeWindowMinutes) {
  const date = DateTime.fromMillis(timestamp, { zone: timezone })
  const minutesIntoDay = date.hour * 60 + date.minute
  return date.second === 0 &&
    date.millisecond === 0 &&
    minutesIntoDay % timeWindowMinutes === 0
}

function validateTimezoneAlignment (
  startsAtTs,
  timezone,
  timeWindowMinutes
) {
  const year = DateTime.fromMillis(startsAtTs, { zone: timezone }).year
  for (const month of [1, 7]) {
    const offsetMinutes = DateTime.fromObject({
      year,
      month,
      day: 1
    }, { zone: timezone }).offset
    if (offsetMinutes % timeWindowMinutes !== 0) {
      throw new errors.USER_SCHEDULE_INVALID_TIMEZONE(
        `${timezone} (UTC offset is not a multiple of the time window)`
      )
    }
  }
}

function validateRrule (rrule, timeWindowMinutes) {
  try {
    const rruleOptions = parseRrule(rrule)
    const interval = rruleOptions.interval ?? 1
    let recurrenceSeconds = null
    if (rruleOptions.freq === RRule.HOURLY) {
      recurrenceSeconds = interval * 60 * 60
    } else if (rruleOptions.freq === RRule.MINUTELY) {
      recurrenceSeconds = interval * 60
    } else if (rruleOptions.freq === RRule.SECONDLY) {
      recurrenceSeconds = interval
    }

    const overridesStartTime = rruleOptions.byhour != null ||
      rruleOptions.byminute != null ||
      rruleOptions.bysecond != null
    const timeWindowSeconds = timeWindowMinutes * 60
    const recurrenceIsMisaligned = recurrenceSeconds != null &&
      recurrenceSeconds % timeWindowSeconds !== 0
    const countIsTooLarge = rruleOptions.count != null &&
      rruleOptions.count > MAX_RRULE_OCCURRENCES
    if (overridesStartTime || recurrenceIsMisaligned || countIsTooLarge) {
      throw new Error('RRULE occurrences must align with time windows')
    }
  } catch {
    throw new errors.USER_SCHEDULE_INVALID_RRULE(rrule)
  }
}

function validateUserScheduleInput (input, timeWindowMinutes) {
  const {
    name,
    startsAt,
    durationMinutes,
    rrule,
    timezone
  } = input

  if (name.trim() === '') {
    throw new errors.USER_SCHEDULE_INVALID_NAME(name)
  }
  if (!IANAZone.isValidZone(timezone)) {
    throw new errors.USER_SCHEDULE_INVALID_TIMEZONE(timezone)
  }

  const startsAtTs = new Date(startsAt).getTime()
  if (!Number.isFinite(startsAtTs)) {
    throw new errors.USER_SCHEDULE_INVALID_TIME('startsAt must be a valid timestamp')
  }

  const hasValidDuration =
    durationMinutes >= timeWindowMinutes &&
    durationMinutes <= MINUTES_PER_DAY &&
    durationMinutes % timeWindowMinutes === 0

  if (!hasValidDuration) {
    throw new errors.USER_SCHEDULE_INVALID_TIME(
      'durationMinutes must be a whole number of time windows between one window and 1440 minutes'
    )
  }

  validateTimezoneAlignment(startsAtTs, timezone, timeWindowMinutes)
  if (!isTimeWindowBoundary(startsAtTs, timezone, timeWindowMinutes)) {
    throw new errors.USER_SCHEDULE_INVALID_TIME(
      'startsAt must land on a time-window boundary'
    )
  }

  if (rrule) validateRrule(rrule, timeWindowMinutes)
}

async function userSchedulesPlugin (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    app.log.info('[User Schedules] Skipped - algorithm version is v1')
    return
  }

  const { sql, db, entities } = app.platformatic
  const timeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const clusterTimezone = app.env.PLT_SCALER_TIME_SLOT_TIMEZONE
  const predictionHorizonDays = app.env.PLT_SCALER_PATTERN_PREDICTION_DAYS
  const occurrenceLimit = app.env.PLT_SCALER_SUGGESTION_OCCURRENCES_LIMIT
  const userScheduleEntity = entities.userSchedule
  const scheduleEntity = entities.schedule

  app.decorate('getUserSchedules', (
    applicationId,
    now = Date.now()
  ) => {
    const nowDate = new Date(now)
    return db.query(sql`
      SELECT
        user_schedule.id,
        user_schedule.name,
        user_schedule.min_pods AS "minPods",
        user_schedule.status,
        schedule.starts_at AS "startsAt",
        schedule.timezone,
        user_schedule.expires_at AS "expiresAt"
      FROM user_schedules AS user_schedule
      JOIN schedules AS schedule ON schedule.id = user_schedule.schedule_id
      WHERE user_schedule.application_id = ${applicationId}
        AND user_schedule.status = 'active'
        AND schedule.is_active = true
        AND (
          user_schedule.expires_at IS NULL
          OR user_schedule.expires_at > ${nowDate}
        )
      ORDER BY user_schedule.created_at DESC
    `)
  })

  async function findUserSchedule (
    applicationId,
    userScheduleId,
    tx = db
  ) {
    const userSchedules = await userScheduleEntity.find({
      fields: ['scheduleId', 'status'],
      where: {
        applicationId: { eq: applicationId },
        id: { eq: userScheduleId }
      },
      limit: 1,
      tx
    })
    return userSchedules[0] ?? null
  }

  app.decorate('getUserScheduleDetails', async (
    applicationId,
    userScheduleId,
    now = Date.now()
  ) => {
    const userSchedule = await findUserSchedule(applicationId, userScheduleId)
    if (!userSchedule) {
      throw new errors.USER_SCHEDULE_NOT_FOUND(userScheduleId)
    }

    const schedules = await scheduleEntity.find({
      where: { id: { eq: userSchedule.scheduleId } },
      limit: 1
    })
    const schedule = schedules[0]
    if (!schedule) {
      throw new errors.USER_SCHEDULE_NOT_FOUND(userScheduleId)
    }

    return {
      occurrences: getScheduleOccurrenceIds(schedule, {
        applicationId,
        timeWindowMinutes,
        now,
        pastLimit: occurrenceLimit,
        horizonDays: predictionHorizonDays,
        calendarTimezone: clusterTimezone
      })
    }
  })

  app.decorate('createUserSchedule', async (applicationId, input) => {
    validateUserScheduleInput(input, timeWindowMinutes)

    const timezone = input.timezone
    const rrules = input.rrule ? [input.rrule] : []
    let expiresAt
    try {
      expiresAt = getScheduleExpiresAt({
        startsAt: input.startsAt,
        durationMinutes: input.durationMinutes,
        timezone,
        rrules
      })
    } catch {
      throw new errors.USER_SCHEDULE_INVALID_RRULE(input.rrule)
    }

    const userSchedule = await db.tx(async (tx) => {
      const schedule = await scheduleEntity.save({
        input: {
          applicationId,
          minPods: input.minPods,
          priority: USER_SCHEDULE_PRIORITY,
          keys: [],
          startsAt: new Date(input.startsAt),
          durationMinutes: input.durationMinutes,
          timezone,
          rrules,
          expiresAt,
          isActive: true
        },
        tx
      })
      const userSchedule = await userScheduleEntity.save({
        input: {
          scheduleId: schedule.id,
          applicationId,
          name: input.name,
          minPods: input.minPods,
          expiresAt,
          status: 'active'
        },
        tx
      })

      return { id: userSchedule.id }
    })

    app.updateAppScheduledSlots(applicationId)
      .catch((err) => app.log.error(
        { err, applicationId },
        'scheduled slots update failed'
      ))
    return userSchedule
  })

  app.decorate('cancelUserSchedule', async (
    applicationId,
    userScheduleId
  ) => {
    const now = Date.now()
    const endedAt = new Date(now)
    const cancelledUserSchedule = await db.tx(async (tx) => {
      const userSchedule = await findUserSchedule(
        applicationId,
        userScheduleId,
        tx
      )
      if (!userSchedule || userSchedule.status !== 'active') {
        throw new errors.USER_SCHEDULE_NOT_FOUND(userScheduleId)
      }

      await userScheduleEntity.save({
        input: {
          id: userScheduleId,
          status: 'cancelled',
          endedAt,
          updatedAt: endedAt
        },
        tx
      })
      await scheduleEntity.save({
        input: {
          id: userSchedule.scheduleId,
          isActive: false,
          updatedAt: endedAt
        },
        tx
      })

      return { id: userScheduleId, status: 'cancelled' }
    })

    app.updateAppScheduledSlots(applicationId)
      .catch((err) => app.log.error(
        { err, applicationId },
        'scheduled slots update failed'
      ))
    return cancelledUserSchedule
  })
}

const plugin = fp(userSchedulesPlugin, {
  name: 'user-schedules',
  dependencies: ['env', 'scheduler']
})

module.exports = plugin
module.exports.validateUserScheduleInput = validateUserScheduleInput
