'use strict'

const fp = require('fastify-plugin')
const errors = require('../lib/errors')

// User-created floors (custom_schedules). Mutations go through the phase-1 choke point
// (commitWithHorizonRebuild, owned by the suggestions plugin) so the row and the rebuilt plan
// commit together. v1/OSS: dormant, like the suggestions plugin.
module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    app.log.info('[Custom Schedules] Skipped - algorithm version is v1')
    return
  }

  let validateCustomScheduleInput
  try {
    ;({ validateCustomScheduleInput } = require('../lib/custom-schedules/validate'))
  } catch {
    throw new Error(
      'The pattern scaling algorithm is not available in the OSS version of ICC. ' +
      'Please set PLT_SCALER_ALGORITHM_VERSION to "v1" or upgrade to the commercial version.'
    )
  }

  const windowMs = Number(app.env.PLT_SCALER_TIME_WINDOW_MINUTES) * 60 * 1000
  const entity = () => app.platformatic.entities.customSchedule

  app.decorate('createCustomSchedule', async (applicationId, input) => {
    validateCustomScheduleInput(input, { windowMs })
    return app.commitWithHorizonRebuild(applicationId, (tx) =>
      entity().save({
        input: {
          applicationId,
          name: input.name ?? null,
          dtstart: new Date(input.dtstart),
          dtend: new Date(input.dtend),
          rrule: input.rrule ?? null,
          timezone: input.timezone ?? 'UTC',
          minPods: input.minPods,
          status: 'active'
        },
        tx
      }))
  })

  // Cancel = status flip, kept as history; the days it covered fall back to whatever the
  // rebuild resolves (suggestions, or nothing). Reached via the UNIFIED cancel endpoint.
  app.decorate('cancelCustomSchedule', async (id) => {
    const rows = await entity().find({ where: { id: { eq: id } }, limit: 1 })
    const existing = rows[0]
    if (!existing || existing.status !== 'active') throw new errors.SUGGESTION_NOT_FOUND(id)
    await app.commitWithHorizonRebuild(existing.applicationId, (tx) =>
      entity().save({
        input: { id, status: 'cancelled', endedAt: new Date(), updatedAt: new Date() },
        tx
      }))
    return { id, status: 'cancelled' }
  })
}, {
  name: 'custom-schedules',
  dependencies: ['env', 'suggestions']
})
