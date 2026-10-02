'use strict'

const TEAM_EVENT_TYPES = {
  TEAM_CREATE: 'Team Create',
  TEAM_UPDATE: 'Team Update',
  TEAM_DELETE: 'Team Delete',
  TEAM_MEMBER_ADD: 'Team Member Add',
  TEAM_MEMBER_REMOVE: 'Team Member Remove',
  TEAM_MEMBER_ROLE_CHANGE: 'Team Member Role Change',
  TEAM_APPLICATION_ASSIGN: 'Team Watt Assign',
  TEAM_APPLICATION_UNASSIGN: 'Team Watt Unassign'
}

function describe (type, data) {
  const team = `team "${data.teamName}"`
  switch (type) {
    case 'TEAM_CREATE':
      return `created ${team}`
    case 'TEAM_UPDATE':
      return `updated ${team}`
    case 'TEAM_DELETE':
      return `deleted ${team}`
    case 'TEAM_MEMBER_ADD':
      return `added ${data.memberEmail} to ${team} as ${data.role}`
    case 'TEAM_MEMBER_REMOVE':
      return `removed ${data.memberEmail} from ${team}`
    case 'TEAM_MEMBER_ROLE_CHANGE':
      return `changed ${data.memberEmail} to ${data.role} in ${team}`
    case 'TEAM_APPLICATION_ASSIGN':
      return `assigned a Watt to ${team}`
    case 'TEAM_APPLICATION_UNASSIGN':
      return `removed a Watt from ${team}`
  }
}

// `targetId` is the team id. Watt assignment events also carry the
// application id, so readers of that Watt see them.
function teamEvent (type, { userId, username, applicationId, targetId, data = {} }) {
  return {
    userId,
    username,
    applicationId: applicationId ?? null,
    objectId: targetId,
    objectType: 'team',
    event: type,
    description: describe(type, data).slice(0, 255),
    data
  }
}

module.exports = teamEvent
module.exports.TEAM_EVENT_TYPES = TEAM_EVENT_TYPES
