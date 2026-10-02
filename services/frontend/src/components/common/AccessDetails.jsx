import React from 'react'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import teamsStyles from '~/components/settings/teams/Teams.module.css'
import { effectiveAccessLines, roleLabel, teamScopeLabel } from '~/permissions'

// Read-only view of GET /users/:id/grants: global role, team memberships and
// the effective access they produce. Shared by Profile ("My access") and the
// super-admin user access panel, which adds actions through the render props.
export default function AccessDetails ({
  grantsResponse,
  applicationNames = {},
  renderGlobalRoleAction = null,
  renderTeamActions = null,
  teamsHeaderAction = null,
  emptyTeamsText = 'Not a member of any team.'
}) {
  if (!grantsResponse) return null
  const teams = grantsResponse.teams ?? []
  const lines = effectiveAccessLines(grantsResponse, applicationNames)

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`} data-testid='access-details'>
      <div className={teamsStyles.sectionHeader}>
        <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`}>
          Global role: <span data-testid='global-role'>{roleLabel(grantsResponse.role)}</span>
        </p>
        {renderGlobalRoleAction && renderGlobalRoleAction()}
      </div>

      <div className={teamsStyles.card}>
        <div className={teamsStyles.sectionHeader}>
          <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`}>Teams</p>
          {teamsHeaderAction}
        </div>
        {teams.length === 0
          ? <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>{emptyTeamsText}</p>
          : (
            <div className={teamsStyles.table}>
              <table>
                <thead>
                  <tr>
                    <th>Team</th>
                    <th>Role</th>
                    <th>Scope</th>
                    {renderTeamActions && <th />}
                  </tr>
                </thead>
                <tbody>
                  {teams.map((team) => (
                    <tr key={team.id} data-testid='access-team'>
                      <td className={typographyStyles.textWhite}>{team.name}</td>
                      <td>{roleLabel(team.role)}</td>
                      <td>{teamScopeLabel(team)}</td>
                      {renderTeamActions && <td><div className={teamsStyles.actions}>{renderTeamActions(team)}</div></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
      </div>

      <hr className={teamsStyles.divider} />

      <div className={teamsStyles.section}>
        <p className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`}>Effective access</p>
        {lines.length === 0
          ? <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`} data-testid='no-access-line'>No access: no team grants any Watt.</p>
          : (
            <ul className={teamsStyles.plainList}>
              {lines.map((line) => (
                <li key={line.key} data-testid='access-line'>
                  <span className={typographyStyles.textWhite}>{line.label}: {roleLabel(line.role)}</span>
                  {line.sources.length > 0 && <span> (from {line.sources.join(', ')})</span>}
                </li>
              ))}
            </ul>
            )}
      </div>
    </div>
  )
}
