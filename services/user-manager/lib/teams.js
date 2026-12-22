'use strict'

const errors = require('./errors')

const TEAM_ROLES = ['admin', 'viewer']
const uuid = { type: 'string', format: 'uuid' }

const teamSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string', nullable: true },
    allApplications: { type: 'boolean' },
    membersCount: { type: 'integer' },
    applicationsCount: { type: 'integer' },
    role: { type: 'string', nullable: true },
    createdAt: { type: 'string', nullable: true },
    updatedAt: { type: 'string', nullable: true }
  }
}

// Team management is super-admin only. A request without `x-user` comes
// from another ICC service and is trusted.
function assertTeamsManager (req) {
  if (req?.user && req.user.role !== 'super-admin') {
    throw new errors.SuperAdminRequiredError('manage teams')
  }
}

function toIso (value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

function teamRow (row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    allApplications: row.all_applications ?? row.allApplications,
    membersCount: row.members_count !== undefined ? Number(row.members_count) : undefined,
    applicationsCount: row.applications_count !== undefined ? Number(row.applications_count) : undefined,
    role: row.member_role ?? null,
    createdAt: toIso(row.created_at ?? row.createdAt),
    updatedAt: toIso(row.updated_at ?? row.updatedAt)
  }
}

function normalizeTeamName (name) {
  if (typeof name !== 'string') return name
  return name.trim()
}

module.exports = {
  TEAM_ROLES,
  uuid,
  teamSchema,
  assertTeamsManager,
  toIso,
  teamRow,
  normalizeTeamName
}
