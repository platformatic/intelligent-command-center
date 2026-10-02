'use strict'

const { mergeRole, emptyGrants } = require('../../../lib/permissions')

// Rows are one per (membership, assigned application). A membership in an
// all-Watts team has `applicationId: null`; so does a membership in a team
// with no Watts yet, which grants nothing.
function reduceGrants (rows) {
  const grants = emptyGrants()
  for (const row of rows) {
    if (row.allApplications) {
      grants.all = mergeRole(grants.all, row.role)
    } else if (row.applicationId) {
      grants.apps[row.applicationId] = mergeRole(grants.apps[row.applicationId], row.role)
    }
  }
  return grants
}

async function loadGrantRows (db, sql, userIds) {
  const rows = await db.query(sql`
    SELECT tm.user_id, tm.role, t.id AS team_id, t.name AS team_name,
      t.all_applications, ta.application_id
    FROM team_members tm
    JOIN teams t ON t.id = tm.team_id
    LEFT JOIN team_applications ta ON ta.team_id = t.id AND t.all_applications = false
    WHERE tm.user_id IN (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})
    ORDER BY t.name
  `)
  const out = []
  for (const row of rows) {
    out.push({
      userId: row.user_id,
      role: row.role,
      teamId: row.team_id,
      teamName: row.team_name,
      allApplications: row.all_applications,
      applicationId: row.application_id
    })
  }
  return out
}

// Effective grant set for one user. A super-admin needs no team rows.
async function computeGrants (db, sql, user) {
  if (!user) return emptyGrants()
  if (user.role === 'super-admin') return { all: 'admin', apps: {} }
  const rows = await loadGrantRows(db, sql, [user.id])
  return reduceGrants(rows)
}

// Grants plus the memberships behind them, for the user access panel and
// the Profile page.
async function computeGrantDetails (db, sql, user) {
  const grants = await computeGrants(db, sql, user)
  const rows = await loadGrantRows(db, sql, [user.id])

  const teams = new Map()
  for (const row of rows) {
    let team = teams.get(row.teamId)
    if (!team) {
      team = {
        id: row.teamId,
        name: row.teamName,
        role: row.role,
        allApplications: row.allApplications,
        applicationIds: []
      }
      teams.set(row.teamId, team)
    }
    if (row.applicationId) team.applicationIds.push(row.applicationId)
  }

  // For each grant, the teams that give the winning role.
  const sources = { all: [], apps: {} }
  for (const team of teams.values()) {
    if (team.allApplications && grants.all === team.role) {
      sources.all.push(team.name)
    }
    for (const applicationId of team.applicationIds) {
      if (grants.apps[applicationId] === team.role) {
        sources.apps[applicationId] ||= []
        sources.apps[applicationId].push(team.name)
      }
    }
  }

  return { grants, teams: [...teams.values()], sources }
}

// One pass over every user for the Users table.
async function computeGrantSummaries (db, sql, users) {
  const summaries = {}
  const ids = []
  for (const user of users) {
    summaries[user.id] = {
      teamsCount: 0,
      all: user.role === 'super-admin' ? 'admin' : null,
      appAdminCount: 0,
      appViewerCount: 0
    }
    if (user.role !== 'super-admin') ids.push(user.id)
  }
  if (ids.length === 0) return summaries

  const rows = await loadGrantRows(db, sql, ids)
  const byUser = new Map()
  const teamsByUser = new Map()
  for (const row of rows) {
    if (!byUser.has(row.userId)) {
      byUser.set(row.userId, [])
      teamsByUser.set(row.userId, new Set())
    }
    byUser.get(row.userId).push(row)
    teamsByUser.get(row.userId).add(row.teamId)
  }

  for (const [userId, userRows] of byUser) {
    const grants = reduceGrants(userRows)
    const summary = summaries[userId]
    summary.teamsCount = teamsByUser.get(userId).size
    summary.all = grants.all
    for (const role of Object.values(grants.apps)) {
      // An app grant that does not beat the all-Watts role adds nothing.
      if (mergeRole(grants.all, role) === grants.all) continue
      if (role === 'admin') summary.appAdminCount++
      else summary.appViewerCount++
    }
  }
  return summaries
}

module.exports = {
  reduceGrants,
  computeGrants,
  computeGrantDetails,
  computeGrantSummaries,
  mergeRole
}
