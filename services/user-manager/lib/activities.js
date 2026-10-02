'use strict'

const { request } = require('undici')
const { urlFor } = require('../../../lib/clients-plugin')

// Records a TEAM_* event in the activities service. An audit failure is
// logged, never returned to the caller: the change itself has committed.
async function recordTeamActivity (log, req, type, { teamId, applicationId, data }) {
  const actor = req?.user
  try {
    const { statusCode, body } = await request(`${urlFor('activities')}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type,
        userId: actor?.id,
        username: actor?.username ?? actor?.email,
        targetId: teamId,
        applicationId,
        data
      })
    })
    if (statusCode !== 200) {
      log.warn({ type, teamId, statusCode, response: await body.text() }, 'failed to record team activity')
    } else {
      await body.dump()
    }
  } catch (err) {
    log.warn({ err, type, teamId }, 'failed to record team activity')
  }
}

module.exports = { recordTeamActivity }
