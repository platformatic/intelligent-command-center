import React, { useEffect, useState } from 'react'
import { DULLS_BACKGROUND_COLOR, ERROR_RED, MARGIN_0, OPACITY_30, RICH_BLACK, TRANSPARENT, WHITE } from '@platformatic/ui-components/src/components/constants'
import { Button, HorizontalSeparator } from '@platformatic/ui-components'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import teamsStyles from '~/components/settings/teams/Teams.module.css'
import AccessDetails from '~/components/common/AccessDetails'
import ChangeRoleUser from './ChangeRoleUser'
import RemoveUser from './RemoveUser'
import {
  addTeamMember,
  callApiChangeRoleUser,
  callApiRemoveUser,
  getUserGrants,
  removeTeamMember,
  resendInvitation,
  updateTeamMember
} from '~/api'
import {
  deliveryLabel,
  isDeliveryRetryable,
  isSuperAdmin,
  protectedAccountReason,
  roleLabel,
  userStatus
} from '~/permissions'
import { TEAM_ROLE_ADMIN, TEAM_ROLE_VIEWER } from '~/ui-constants'
import useICCStore from '~/useICCStore'

async function responseError (res, fallback) {
  try {
    const body = await res.json()
    return body.message || fallback
  } catch {
    return fallback
  }
}

// A user's global role, team memberships and resulting access, for
// super-admins. The effective access is read-only; the actions edit the
// global role and the memberships that produce it.
export default function UserAccessPanel ({
  user,
  loggedUser,
  superAdminCount = 0,
  teams = [],
  applicationNames = {},
  onChanged = () => {},
  onRemoved = () => {}
}) {
  const refreshAccess = useICCStore((state) => state.refreshAccess)
  const accessVersion = useICCStore((state) => state.accessVersion)
  const [grantsResponse, setGrantsResponse] = useState(null)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  // 'role' | 'remove' | { removeTeam } while a confirmation is shown.
  const [confirming, setConfirming] = useState(null)
  const [addTeamId, setAddTeamId] = useState('')
  const [addRole, setAddRole] = useState(TEAM_ROLE_VIEWER)
  const [delivery, setDelivery] = useState(user.invitation ?? null)

  const protectedReason = protectedAccountReason(user, loggedUser, superAdminCount)
  const displayName = user.username || user.email

  async function load () {
    try {
      setGrantsResponse(await getUserGrants(user.id))
      setError(null)
    } catch (err) {
      setError(err.message)
    }
  }

  useEffect(() => {
    load()
  }, [user.id, accessVersion])

  async function run (action, successText) {
    setBusy(true)
    setNotice(null)
    try {
      await action()
      if (successText) setNotice({ type: 'success', text: successText })
      await load()
      onChanged()
      refreshAccess()
    } catch (err) {
      setNotice({ type: 'error', text: err.message })
    } finally {
      setBusy(false)
      setConfirming(null)
    }
  }

  async function changeGlobalRole (newRole) {
    await run(async () => {
      const res = await callApiChangeRoleUser(user.id, newRole)
      if (!res.ok) throw new Error(await responseError(res, 'Failed to change the global role'))
    }, `Global role changed to ${roleLabel(newRole)}.`)
  }

  async function removeUser () {
    setBusy(true)
    try {
      const res = await callApiRemoveUser(user.id)
      if (!res.ok) throw new Error(await responseError(res, 'Failed to remove the user'))
      onChanged()
      onRemoved(user)
    } catch (err) {
      setNotice({ type: 'error', text: err.message })
      setConfirming(null)
    } finally {
      setBusy(false)
    }
  }

  async function resend () {
    setBusy(true)
    try {
      const outcome = await resendInvitation(user.id)
      setDelivery(outcome.delivery)
      setNotice({
        type: isDeliveryRetryable(outcome.delivery) ? 'error' : 'success',
        text: `${deliveryLabel(outcome.delivery)}${outcome.error ? `: ${outcome.error}` : ''}`
      })
      onChanged()
    } catch (err) {
      setNotice({ type: 'error', text: err.message })
    } finally {
      setBusy(false)
    }
  }

  if (confirming === 'role') {
    return (
      <ChangeRoleUser
        username={displayName}
        currentRole={user.role}
        onClickCancel={() => setConfirming(null)}
        onClickConfirm={changeGlobalRole}
      />
    )
  }

  if (confirming === 'remove') {
    return (
      <RemoveUser
        username={user.username}
        email={user.email}
        onClickCancel={() => setConfirming(null)}
        onClickConfirm={removeUser}
      />
    )
  }

  if (confirming?.removeTeam) {
    const team = confirming.removeTeam
    return (
      <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`}>
        <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite}`}>
          <span className={typographyStyles.opacity70}>Remove </span>{displayName}<span className={typographyStyles.opacity70}> from </span>{team.name}<span className={typographyStyles.opacity70}>?</span>
          <br /><br />
          <span className={typographyStyles.opacity70}>
            Their access to {team.allApplications ? 'every Watt' : `the ${team.applicationIds?.length ?? 0} Watt(s) of this team`} may change. Another team can still grant the same Watts.
          </span>
        </p>
        <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />
        <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
          <Button type='button' label='Cancel' onClick={() => setConfirming(null)} color={WHITE} backgroundColor={TRANSPARENT} textClass={typographyStyles.desktopButtonSmall} paddingClass={commonStyles.smallButtonPadding} />
          <Button
            type='button'
            label={busy ? 'Removing...' : 'Remove from team'}
            onClick={() => run(() => removeTeamMember(team.id, user.id), `Removed from ${team.name}.`)}
            disabled={busy}
            color={WHITE}
            backgroundColor={ERROR_RED}
            hoverEffect={DULLS_BACKGROUND_COLOR}
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            bordered={false}
          />
        </div>
      </div>
    )
  }

  const memberTeamIds = new Set((grantsResponse?.teams ?? []).map(team => team.id))
  const availableTeams = teams.filter(team => !memberTeamIds.has(team.id))
  const selectedAddTeam = availableTeams.find(team => team.id === addTeamId) ?? null

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`} data-testid='user-access-panel'>
      <div className={teamsStyles.sectionHeader}>
        <div className={commonStyles.tinyFlexBlock}>
          <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>{displayName}</p>
          {user.username && <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>{user.email}</p>}
          {user.joined === false && (
            <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>
              Status: {userStatus(user)}{delivery ? ` (${deliveryLabel(delivery)})` : ''}
            </p>
          )}
        </div>
        <div className={teamsStyles.actions}>
          {user.joined === false && (
            <Button
              type='button'
              label='Resend invitation'
              onClick={resend}
              disabled={busy || !isDeliveryRetryable(delivery)}
              color={WHITE}
              backgroundColor={TRANSPARENT}
              textClass={typographyStyles.desktopButtonSmall}
              paddingClass={commonStyles.smallButtonPadding}
            />
          )}
          <Button
            type='button'
            label='Remove user'
            onClick={() => setConfirming('remove')}
            disabled={busy || protectedReason !== null}
            color={ERROR_RED}
            backgroundColor={TRANSPARENT}
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
          />
        </div>
      </div>

      {protectedReason && (
        <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`} data-testid='protected-reason'>{protectedReason}</p>
      )}

      {notice && (
        <div className={`${teamsStyles.notice} ${notice.type === 'error' ? teamsStyles.noticeError : teamsStyles.noticeSuccess}`}>
          <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}>{notice.text}</p>
        </div>
      )}

      <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />

      {error && <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textErrorRed}`}>Failed to load access: {error}</p>}
      {!grantsResponse && !error && <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>Loading access...</p>}

      {grantsResponse && (
        <AccessDetails
          grantsResponse={grantsResponse}
          applicationNames={applicationNames}
          renderGlobalRoleAction={() => (
            <Button
              type='button'
              label={isSuperAdmin(user) ? 'Revert to user' : 'Make super-admin'}
              onClick={() => setConfirming('role')}
              disabled={busy || protectedReason !== null}
              color={RICH_BLACK}
              backgroundColor={WHITE}
              hoverEffect={DULLS_BACKGROUND_COLOR}
              textClass={typographyStyles.desktopButtonSmall}
              paddingClass={commonStyles.smallButtonPadding}
            />
          )}
          renderTeamActions={(team) => (
            <>
              <Button
                type='button'
                label={team.role === TEAM_ROLE_ADMIN ? 'Make viewer' : 'Make admin'}
                onClick={() => {
                  const next = team.role === TEAM_ROLE_ADMIN ? TEAM_ROLE_VIEWER : TEAM_ROLE_ADMIN
                  run(() => updateTeamMember(team.id, user.id, next), `Role in ${team.name} changed to ${roleLabel(next)}.`)
                }}
                disabled={busy}
                color={WHITE}
                backgroundColor={TRANSPARENT}
                textClass={typographyStyles.desktopButtonSmall}
                paddingClass={commonStyles.smallButtonPadding}
              />
              <Button
                type='button'
                label='Remove'
                onClick={() => setConfirming({ removeTeam: team })}
                disabled={busy}
                color={ERROR_RED}
                backgroundColor={TRANSPARENT}
                textClass={typographyStyles.desktopButtonSmall}
                paddingClass={commonStyles.smallButtonPadding}
              />
            </>
          )}
          teamsHeaderAction={availableTeams.length > 0 && (
            <div className={teamsStyles.actions}>
              <select className={teamsStyles.select} value={addTeamId} onChange={(event) => setAddTeamId(event.target.value)} aria-label='Team'>
                <option value=''>Add to team...</option>
                {availableTeams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
              <select className={teamsStyles.select} value={addRole} onChange={(event) => setAddRole(event.target.value)} aria-label='Role'>
                <option value={TEAM_ROLE_VIEWER}>Viewer</option>
                <option value={TEAM_ROLE_ADMIN}>Admin</option>
              </select>
              <Button
                type='button'
                label='Add'
                onClick={() => {
                  const team = selectedAddTeam
                  setAddTeamId('')
                  run(() => addTeamMember(team.id, user.id, addRole), `Added to ${team.name} as ${roleLabel(addRole)}.`)
                }}
                disabled={busy || !selectedAddTeam}
                color={RICH_BLACK}
                backgroundColor={WHITE}
                textClass={typographyStyles.desktopButtonSmall}
                paddingClass={commonStyles.smallButtonPadding}
              />
            </div>
          )}
          emptyTeamsText={isSuperAdmin(user) ? 'Not a member of any team. A super-admin has access to every Watt anyway.' : 'Not a member of any team: this user sees no Watts.'}
        />
      )}
    </div>
  )
}
