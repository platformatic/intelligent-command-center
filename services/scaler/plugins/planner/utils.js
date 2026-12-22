'use strict'

const { DateTime } = require('luxon')

// The most pods a schedule sets
const MAX_SCHEDULE_PODS = 1000

// The pods a suggestion sets as a schedule: at least a pod, at most a schedule's most
function getSuggestedPods (suggestion) {
  return Math.min(MAX_SCHEDULE_PODS, Math.max(1, suggestion.minPods))
}

function getClusterDate (timestamp, clusterTimeZone) {
  return DateTime.fromMillis(timestamp, { zone: clusterTimeZone })
}

function getClusterTimeSlotOfDay (timeSlotStart, timeSlotDurationMs, clusterTimeZone) {
  const clusterTimeSlotStart = getClusterDate(timeSlotStart, clusterTimeZone)
  const timeSlotMinutes = timeSlotDurationMs / 60000
  const minutesIntoDay = clusterTimeSlotStart.hour * 60 + clusterTimeSlotStart.minute
  return Math.floor(minutesIntoDay / timeSlotMinutes) + 1
}

function getClusterSlotDate (timestamp, clusterTimeZone) {
  const clusterDateTime = getClusterDate(timestamp, clusterTimeZone)
  const clusterDateTimeMs = Date.UTC(
    clusterDateTime.year,
    clusterDateTime.month - 1,
    clusterDateTime.day,
    clusterDateTime.hour,
    clusterDateTime.minute,
    clusterDateTime.second,
    clusterDateTime.millisecond
  )
  return new Date(clusterDateTimeMs)
}

// The sql-mapper `where` of the schedules in force at an instant: never ending, or ending after it.
function getSchedulesInForceWhere (ts) {
  return { or: [{ endsAt: { eq: null } }, { endsAt: { gt: new Date(ts) } }] }
}

// Waits for, then holds until the transaction `tx` ends, the lock named `lockKey`: transactions
// taking the same one run one at a time. Re-entrant within one transaction.
async function acquireTransactionLock (lockKey, tx, sql) {
  await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`)
}

// Serializes every write to an application's schedules and tags until the transaction `tx` ends:
// a write reads a schedule as in force before changing it. Re-entrant within one transaction.
async function lockApplicationPlanner (applicationId, tx, sql) {
  await acquireTransactionLock(`planner:${applicationId}`, tx, sql)
}

module.exports = {
  MAX_SCHEDULE_PODS,
  getSuggestedPods,
  getSchedulesInForceWhere,
  acquireTransactionLock,
  lockApplicationPlanner,
  getClusterDate,
  getClusterTimeSlotOfDay,
  getClusterSlotDate
}
