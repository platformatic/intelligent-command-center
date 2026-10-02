import React, { useState } from 'react'
import { MARGIN_0, OPACITY_30, TRANSPARENT, WHITE, DULLS_BACKGROUND_COLOR, RICH_BLACK, SMALL } from '@platformatic/ui-components/src/components/constants'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import teamsStyles from '~/components/settings/teams/Teams.module.css'
import { Button, HorizontalSeparator } from '@platformatic/ui-components'
import Forms from '@platformatic/ui-components/src/components/forms'
import ChoiceGroup from '~/components/common/ChoiceGroup'
import { EMAIL_PATTERN, TEAM_ROLE_ADMIN, TEAM_ROLE_VIEWER } from '~/ui-constants'
import { inviteUsers, resendInvitation } from '~/api'
import { deliveryLabel, isDeliveryRetryable, roleLabel } from '~/permissions'

const NO_TEAM = ''

// Normalized, de-duplicated list of the addresses typed in the field.
export function collectEmails (value, chunks) {
  const out = []
  const seen = new Set()
  for (const raw of [...chunks, value]) {
    const email = (raw ?? '').trim()
    if (email === '') continue
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(email)
  }
  return out
}

// The access the batch will grant, stated before sending.
export function inviteSummary (count, team, role) {
  const users = `${count} user${count === 1 ? '' : 's'}`
  if (!team) {
    return `${users} will be invited without a team and will see no Watts until added to one.`
  }
  const scope = team.allApplications
    ? 'every Watt, including future Watts'
    : `${team.applicationsCount ?? 0} Watt${team.applicationsCount === 1 ? '' : 's'}`
  return `${users} will receive ${roleLabel(role)} access to ${team.name}'s ${scope}.`
}

function membershipLabel (entry, teamName) {
  if (!entry.ok) return '-'
  switch (entry.result.membership) {
    case 'created': return `Added to ${teamName}`
    case 'updated': return `Role in ${teamName} updated`
    default: return 'No team'
  }
}

function userLabel (entry) {
  if (!entry.ok) return `Failed: ${entry.error}`
  const { userCreated, joined } = entry.result
  if (userCreated) return 'Invited'
  return joined ? 'Existing user' : 'Already invited'
}

// Invites one or more users, optionally into one team with one membership
// role. One request per email: the result of each address is shown, failed
// requests can be retried without repeating the successful ones, and a
// failed or unknown email delivery can be resent separately.
function InviteUser ({
  teams = [],
  initialTeamId = NO_TEAM,
  onClickCancel = () => {},
  onDone = () => {}
}) {
  const [form, setForm] = useState({ inviteEmail: '' })
  const [chunks, setChunks] = useState([])
  const [emailError, setEmailError] = useState('')
  const [emailPlaceHolder, setEmailPlaceHolder] = useState('example@gmail.com')
  const [teamId, setTeamId] = useState(initialTeamId || NO_TEAM)
  const [role, setRole] = useState(TEAM_ROLE_VIEWER)
  const [sending, setSending] = useState(false)
  const [results, setResults] = useState(null)
  const [busyEmail, setBusyEmail] = useState(null)

  const emails = collectEmails(form.inviteEmail, chunks)
  const invalidEmails = emails.filter(email => !EMAIL_PATTERN.test(email))
  const team = teams.find(t => t.id === teamId) ?? null
  const teamOptions = [{ label: 'No team', value: NO_TEAM }]
  for (const t of teams) teamOptions.push({ label: t.name, value: t.id })

  function handleChangeEmail ({ value, chunks }) {
    setForm({ inviteEmail: value })
    setChunks([...chunks])
    setEmailPlaceHolder(chunks.length > 0 ? '' : 'example@gmail.com')
    const invalid = value.length > 0 && !EMAIL_PATTERN.test(value.trim())
    setEmailError(invalid ? 'The field is not valid, make sure you typed a correct email address' : '')
  }

  async function send (list) {
    return inviteUsers(list, team ? { teamId: team.id, role } : {})
  }

  async function onSubmit (event) {
    event?.preventDefault()
    if (emails.length === 0 || invalidEmails.length > 0) return
    setSending(true)
    try {
      setResults(await send(emails))
    } finally {
      setSending(false)
    }
  }

  async function retry (email) {
    setBusyEmail(email)
    try {
      const [entry] = await send([email])
      setResults(current => current.map(r => r.email === email ? entry : r))
    } finally {
      setBusyEmail(null)
    }
  }

  async function retryFailed () {
    for (const entry of results) {
      if (!entry.ok) await retry(entry.email)
    }
  }

  async function resend (entry) {
    setBusyEmail(entry.email)
    try {
      const outcome = await resendInvitation(entry.result.userId)
      setResults(current => current.map(r => r.email === entry.email
        ? { ...r, result: { ...r.result, delivery: outcome.delivery, error: outcome.error } }
        : r))
    } catch (err) {
      setResults(current => current.map(r => r.email === entry.email
        ? { ...r, result: { ...r.result, delivery: 'failed', error: err.message } }
        : r))
    } finally {
      setBusyEmail(null)
    }
  }

  if (results) {
    const failed = results.filter(r => !r.ok).length
    const deliveryProblems = results.filter(r => r.ok && isDeliveryRetryable(r.result.delivery)).length
    return (
      <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`} data-testid='invite-results'>
        <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite}`}>
          {results.length - failed} of {results.length} invitation{results.length === 1 ? '' : 's'} saved.
          {failed > 0 && ` ${failed} failed and can be retried.`}
          {deliveryProblems > 0 && ` ${deliveryProblems} email${deliveryProblems === 1 ? '' : 's'} could not be confirmed as sent.`}
        </p>
        <div className={teamsStyles.table}>
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Invitation</th>
                <th>Team</th>
                <th>Email delivery</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {results.map(entry => (
                <tr key={entry.email} data-testid='invite-result'>
                  <td className={typographyStyles.textWhite}>{entry.email}</td>
                  <td className={entry.ok ? '' : typographyStyles.textErrorRed}>{userLabel(entry)}</td>
                  <td>{membershipLabel(entry, team?.name)}</td>
                  <td className={entry.ok && isDeliveryRetryable(entry.result.delivery) ? typographyStyles.textWarningYellow : ''}>
                    {entry.ok ? deliveryLabel(entry.result.delivery) : '-'}
                    {entry.ok && entry.result.error ? ` (${entry.result.error})` : ''}
                  </td>
                  <td>
                    <div className={teamsStyles.actions}>
                      {!entry.ok && (
                        <Button
                          type='button'
                          label='Retry'
                          onClick={() => retry(entry.email)}
                          disabled={busyEmail !== null}
                          color={WHITE}
                          backgroundColor={TRANSPARENT}
                          textClass={typographyStyles.desktopButtonSmall}
                          paddingClass={commonStyles.smallButtonPadding}
                        />
                      )}
                      {entry.ok && isDeliveryRetryable(entry.result.delivery) && (
                        <Button
                          type='button'
                          label='Resend email'
                          onClick={() => resend(entry)}
                          disabled={busyEmail !== null}
                          color={WHITE}
                          backgroundColor={TRANSPARENT}
                          textClass={typographyStyles.desktopButtonSmall}
                          paddingClass={commonStyles.smallButtonPadding}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />
        <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
          {failed > 0
            ? (
              <Button
                type='button'
                label='Retry failed'
                onClick={retryFailed}
                disabled={busyEmail !== null}
                color={WHITE}
                backgroundColor={TRANSPARENT}
                textClass={typographyStyles.desktopButtonSmall}
                paddingClass={commonStyles.smallButtonPadding}
              />
              )
            : <div />}
          <Button
            type='button'
            label='Done'
            onClick={() => onDone(results.some(r => r.ok))}
            color={RICH_BLACK}
            backgroundColor={WHITE}
            hoverEffect={DULLS_BACKGROUND_COLOR}
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            bordered={false}
          />
        </div>
      </div>
    )
  }

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`}>
      <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite} ${commonStyles.fullWidth}`}>
        <span className={`${typographyStyles.opacity70}`}>Add one or more email addresses, separated by commas. New users get the global role User; make someone a super-admin from their access panel afterwards.</span>
      </p>
      <form onSubmit={onSubmit} className={`${commonStyles.smallFlexBlock} ${commonStyles.fullWidth}`}>
        <Forms.Field
          title='Emails'
          titleClassName={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite} `}
        >
          <Forms.InputWithSeparator
            placeholder={emailPlaceHolder}
            name='inviteEmail'
            borderColor={WHITE}
            value={form.inviteEmail}
            onChange={handleChangeEmail}
            errorMessage={emailError}
            errorMessageTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textErrorRed}`}
            textClass={typographyStyles.desktopBodySmall}
            inputTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}
            backgroundColor={RICH_BLACK}
            separators={[',']}
            beforeIcon={{
              iconName: 'MailIcon',
              color: WHITE,
              size: SMALL
            }}
          />
        </Forms.Field>

        <Forms.Field
          title='Initial team'
          titleClassName={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite} `}
        >
          {/* A native select: its list opens above the modal instead of
              being clipped by the modal's scroll area. */}
          <select
            className={`${teamsStyles.select} ${teamsStyles.selectFull}`}
            value={teamId}
            onChange={(event) => setTeamId(event.target.value)}
            aria-label='Initial team'
          >
            {teamOptions.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </Forms.Field>

        {team && (
          <Forms.Field
            title={`Role in ${team.name}`}
            titleClassName={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite} `}
          >
            <ChoiceGroup
              name='inviteRole'
              value={role}
              onChange={(event) => setRole(event.target.value)}
              options={[
                { value: TEAM_ROLE_VIEWER, label: 'Viewer', description: 'Read only' },
                { value: TEAM_ROLE_ADMIN, label: 'Admin', description: 'Read and change' }
              ]}
            />
          </Forms.Field>
        )}

        {emails.length > 0 && (
          <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`} data-testid='invite-summary'>
            {inviteSummary(emails.length, team, role)}
          </p>
        )}

        <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />

        <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
          <Button
            type='button'
            label='Cancel'
            onClick={() => onClickCancel()}
            color={WHITE}
            backgroundColor={TRANSPARENT}
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
          />
          <Button
            type='button'
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            label={sending ? 'Sending invitations...' : 'Send invitations'}
            onClick={onSubmit}
            color={RICH_BLACK}
            backgroundColor={WHITE}
            hoverEffect={DULLS_BACKGROUND_COLOR}
            disabled={sending || emails.length === 0 || invalidEmails.length > 0}
            bordered={false}
          />
        </div>
      </form>
    </div>
  )
}

export default InviteUser
