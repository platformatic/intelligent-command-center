'use strict'

const errors = require('../../../lib/errors')

// Prometheus label values are interpolated into queries, so only ids made of
// safe characters are accepted in a label regex.
const SAFE_ID = /^[0-9a-zA-Z-]+$/

// `app:read` on the `:appId` path parameter, when the route has one.
async function checkAppIdParam (req) {
  const appId = req.params?.appId
  if (appId) req.assertCan('app:read', appId)
}

// Routes that aggregate over the whole cluster cannot be narrowed per
// application, so only principals that can read every application see them.
function assertCanReadAllApplications (req) {
  if (req.allowedApplicationIds() !== '*') {
    throw new errors.PermissionDeniedError('app:read', '*')
  }
}

// Pod routes are nested under `/apps/:appId`, but the pod metrics are queried
// by pod id alone. A principal restricted to some applications must not read
// another application's pod through an application it can read.
async function checkPodInApplication (req) {
  const { appId, podId } = req.params ?? {}
  if (!appId || !podId || req.allowedApplicationIds() === '*') return

  const instances = await req.controlPlane.getInstances({
    'where.machineId.eq': podId,
    'where.applicationId.eq': appId,
    limit: 1
  })
  if (!instances || instances.length === 0) {
    throw new errors.PermissionDeniedError('app:read', appId)
  }
}

// `null` when every application is visible, otherwise a PromQL matcher
// restricting `applicationId` to the visible ones (`''` when none is).
function applicationIdMatcher (req) {
  const allowed = req.allowedApplicationIds()
  if (allowed === '*') return null

  const ids = []
  for (const id of allowed) {
    if (SAFE_ID.test(id)) ids.push(id)
  }
  if (ids.length === 0) return ''
  return `applicationId=~"${ids.join('|')}"`
}

module.exports = {
  checkAppIdParam,
  assertCanReadAllApplications,
  checkPodInApplication,
  applicationIdMatcher
}
