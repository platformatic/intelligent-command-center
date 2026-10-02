// Frontend copy of the grant checks in the repository's lib/permissions.js.
// The frontend cannot import that CommonJS module, so the logic is mirrored
// here. These checks only drive the UI: the backend enforces the same rules.
import { ROLE_SUPER_ADMIN, TEAM_ROLE_ADMIN, TEAM_ROLE_VIEWER } from './ui-constants.js'

const ROLE_RANK = { [TEAM_ROLE_VIEWER]: 1, [TEAM_ROLE_ADMIN]: 2 }

export function mergeRole (a, b) {
  const rankA = ROLE_RANK[a] || 0
  const rankB = ROLE_RANK[b] || 0
  if (rankA === 0 && rankB === 0) return null
  return rankA >= rankB ? a : b
}

export function isSuperAdmin (user) {
  return user?.role === ROLE_SUPER_ADMIN
}

// Effective team role on one Watt: the highest of the all-Watts grant and
// the Watt-specific grant. A super-admin is an admin everywhere.
export function roleOnApplication (user, applicationId) {
  if (!user) return null
  if (isSuperAdmin(user)) return TEAM_ROLE_ADMIN
  const grants = user.grants
  if (!grants) return null
  const appRole = applicationId ? grants.apps?.[applicationId] : null
  return mergeRole(grants.all, appRole)
}

export function can (user, permission, applicationId) {
  if (!user) return false
  if (isSuperAdmin(user)) return true
  switch (permission) {
    case 'app:read':
      return roleOnApplication(user, applicationId) !== null
    case 'app:write':
      return roleOnApplication(user, applicationId) === TEAM_ROLE_ADMIN
    case 'app:create':
      return user.grants?.all === TEAM_ROLE_ADMIN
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

export function canReadAllApps (user) {
  if (!user) return false
  return isSuperAdmin(user) || Boolean(user.grants?.all)
}

// True when two /api/me payloads grant different access, so lists and
// loaders need to be reloaded.
export function accessChanged (previous, next) {
  if ((previous?.id ?? null) !== (next?.id ?? null)) return true
  if ((previous?.role ?? null) !== (next?.role ?? null)) return true
  const a = previous?.grants ?? {}
  const b = next?.grants ?? {}
  if ((a.all ?? null) !== (b.all ?? null)) return true
  const appsA = a.apps ?? {}
  const appsB = b.apps ?? {}
  const keysA = Object.keys(appsA)
  const keysB = Object.keys(appsB)
  if (keysA.length !== keysB.length) return true
  for (const key of keysA) {
    if (appsA[key] !== appsB[key]) return true
  }
  return false
}

export function roleLabel (role) {
  if (role === TEAM_ROLE_ADMIN) return 'Admin'
  if (role === TEAM_ROLE_VIEWER) return 'Viewer'
  if (role === ROLE_SUPER_ADMIN) return 'Super-admin'
  if (role === 'user') return 'User'
  return role ?? '-'
}

function watts (count) {
  return `${count} Watt${count === 1 ? '' : 's'}`
}

// Short access summary for one row of GET /users/grants-summary, e.g.
// "3 Watts: Admin", "All Watts: Viewer + 3 Admin Watts", "No access".
export function accessSummary (summary) {
  if (!summary) return 'No access'
  if (summary.role === ROLE_SUPER_ADMIN) return 'All Watts: Admin'
  const adminCount = summary.appAdminCount ?? 0
  const viewerCount = summary.appViewerCount ?? 0
  if (summary.all) {
    let text = `All Watts: ${roleLabel(summary.all)}`
    // Only an admin upgrade can beat an all-Watts viewer grant.
    if (adminCount > 0) text += ` + ${adminCount} Admin Watt${adminCount === 1 ? '' : 's'}`
    return text
  }
  const parts = []
  if (adminCount > 0) parts.push(`${watts(adminCount)}: Admin`)
  if (viewerCount > 0) parts.push(`${watts(viewerCount)}: Viewer`)
  if (parts.length === 0) return 'No access'
  return parts.join(', ')
}

// Effective access lines for the user access panel and Profile, built from
// GET /users/:id/grants. The all-Watts grant comes first, followed by the
// Watt-specific grants that raise it. `applicationNames` maps ids to names;
// a Watt the viewer cannot see is shown by its id.
export function effectiveAccessLines (grantsResponse, applicationNames = {}) {
  const lines = []
  if (!grantsResponse) return lines
  if (grantsResponse.role === ROLE_SUPER_ADMIN) {
    lines.push({ key: 'all', label: 'All Watts', role: TEAM_ROLE_ADMIN, sources: ['Super-admin'] })
    return lines
  }
  const grants = grantsResponse.grants ?? { all: null, apps: {} }
  const sources = grantsResponse.sources ?? { all: [], apps: {} }
  if (grants.all) {
    lines.push({ key: 'all', label: 'All Watts', role: grants.all, sources: sources.all ?? [] })
  }
  const appLines = []
  for (const [applicationId, role] of Object.entries(grants.apps ?? {})) {
    if (mergeRole(grants.all, role) === grants.all) continue
    appLines.push({
      key: applicationId,
      label: applicationNames[applicationId] ?? applicationId,
      role,
      sources: sources.apps?.[applicationId] ?? []
    })
  }
  appLines.sort((a, b) => a.label.localeCompare(b.label))
  for (const line of appLines) lines.push(line)
  return lines
}

// "All Watts" or "3 Watts" for a team scope.
export function teamScopeLabel (team) {
  if (!team) return '-'
  if (team.allApplications) return 'All Watts'
  const count = team.applicationsCount ?? team.applicationIds?.length ?? 0
  return watts(count)
}

export function countSuperAdmins (users = []) {
  let count = 0
  for (const user of users) {
    if (isSuperAdmin(user)) count++
  }
  return count
}

// Why a user's global role cannot be changed or the user removed from this
// screen, or null. The backend rejects the same cases with a 400.
export function protectedAccountReason (target, currentUser, superAdminCount) {
  if (!target) return null
  if (currentUser?.id && target.id === currentUser.id) {
    return 'You cannot change the global role of, or remove, your own account.'
  }
  if (isSuperAdmin(target) && superAdminCount <= 1) {
    return 'This is the last super-admin. Make another user super-admin first.'
  }
  return null
}

// Status column of the Users table.
export function userStatus (user) {
  return user?.joined === false ? 'Pending' : 'Active'
}

// Invitation email outcomes that can be retried with the resend route.
export function isDeliveryRetryable (delivery) {
  return delivery === 'failed' || delivery === 'unknown'
}

export function deliveryLabel (delivery) {
  switch (delivery) {
    case 'sent': return 'Email sent'
    case 'failed': return 'Email failed'
    case 'unknown': return 'Email status unknown'
    case 'sending': return 'Email sending'
    case 'pending': return 'Email pending'
    case 'skipped': return 'No email needed (already joined)'
    case 'disabled': return 'Invitation emails disabled'
    default: return delivery ? `Email ${delivery}` : '-'
  }
}

export const DEFAULT_TEAM_NAME = 'Default'

// Fixed id given by user-manager migration 002, so a renamed Default team is
// still recognised.
export const DEFAULT_TEAM_ID = '00000000-0000-0000-0000-000000000001'

export function isDefaultTeam (team) {
  if (team?.id === DEFAULT_TEAM_ID) return true
  return (team?.name ?? '').trim().toLowerCase() === DEFAULT_TEAM_NAME.toLowerCase()
}
