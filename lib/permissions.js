'use strict'

// Pure helpers for the team grant model, shared by user-manager (which
// computes grants) and by every service that checks them.
//
// A grant set is `{ all: 'admin'|'viewer'|null, apps: { [applicationId]: role } }`.
// `all` comes from teams that cover every Watt, `apps` from teams with an
// explicit Watt list. The effective role on a Watt is the highest of the two.

const ROLE_RANK = { viewer: 1, admin: 2 }

const PERMISSIONS = [
  'app:read',
  'app:write',
  'app:create',
  'users:manage',
  'teams:manage',
  'system:read',
  'system:write'
]

function mergeRole (a, b) {
  const rankA = ROLE_RANK[a] || 0
  const rankB = ROLE_RANK[b] || 0
  if (rankA === 0 && rankB === 0) return null
  return rankA >= rankB ? a : b
}

function emptyGrants () {
  return { all: null, apps: {} }
}

function isSuperAdmin (principal) {
  return principal?.role === 'super-admin'
}

function roleOnApplication (grants, applicationId) {
  if (!grants) return null
  const appRole = applicationId ? grants.apps?.[applicationId] : null
  return mergeRole(grants.all, appRole)
}

// Decides a permission for a user or deploy-token principal. Callers without
// a principal (internal services, machines already scoped by the gateway)
// are handled by the permissions plugin, not here.
function can (principal, permission, applicationId) {
  if (!principal) return false

  if (principal.type === 'deploy-token') {
    if (permission !== 'app:read' && permission !== 'app:write') return false
    return Boolean(applicationId) && applicationId === principal.applicationId
  }

  if (isSuperAdmin(principal)) return true

  const grants = principal.grants
  switch (permission) {
    case 'app:read':
      return roleOnApplication(grants, applicationId) !== null
    case 'app:write':
      return roleOnApplication(grants, applicationId) === 'admin'
    case 'app:create':
      return grants?.all === 'admin'
    case 'system:read':
      return true
    case 'users:manage':
    case 'teams:manage':
    case 'system:write':
      return false
    default:
      return false
  }
}

// `'*'` when the principal can read every Watt, otherwise the list of ids.
function allowedApplicationIds (principal) {
  if (!principal) return []
  if (principal.type === 'deploy-token') {
    return principal.applicationId ? [principal.applicationId] : []
  }
  if (isSuperAdmin(principal) || principal.grants?.all) return '*'
  return Object.keys(principal.grants?.apps || {})
}

function canReadAllApplications (principal) {
  return allowedApplicationIds(principal) === '*'
}

module.exports = {
  PERMISSIONS,
  ROLE_RANK,
  mergeRole,
  emptyGrants,
  isSuperAdmin,
  roleOnApplication,
  can,
  allowedApplicationIds,
  canReadAllApplications
}
