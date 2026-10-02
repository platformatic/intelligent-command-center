import React from 'react'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import styles from './TableUsers.module.css'
import teamsStyles from '~/components/settings/teams/Teams.module.css'
import { Button, LoadingSpinnerV2 } from '@platformatic/ui-components'
import NoDataFound from '~/components/ui/NoDataFound'
import { DULLS_BACKGROUND_COLOR, ERROR_RED, RICH_BLACK, SMALL, TRANSPARENT, WHITE } from '@platformatic/ui-components/src/components/constants'
import {
  accessSummary,
  deliveryLabel,
  isDeliveryRetryable,
  protectedAccountReason,
  roleLabel,
  userStatus
} from '~/permissions'

// Users table for super-admins, fed by GET /users/grants-summary (one
// request for every row). A row opens the user access panel; removal stays
// in the row actions and is disabled, with the reason, where the backend
// would reject it.
function TableUsers ({
  users,
  loading = false,
  loggedUser = null,
  superAdminCount = 0,
  canInvite = false,
  onClickAddUser = () => {},
  onClickOpen = (user) => {},
  onClickRemove = (user) => {}
}) {
  if (loading) {
    return (
      <div className={`${styles.container} ${styles.noDataFoundContainer}`}>
        <LoadingSpinnerV2
          loading
          applySentences={{
            containerClassName: `${commonStyles.mediumFlexBlock} ${commonStyles.itemsCenter}`,
            sentences: [{
              style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`,
              text: 'Loading users...'
            }, {
              style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`,
              text: 'This process will just take a few seconds.'
            }]
          }}
          containerClassName={styles.loadingSpinner}
          spinnerProps={{ size: 40, thickness: 3 }}
        />
      </div>
    )
  }

  if (users.length === 0) {
    return (
      <div className={`${styles.container} ${styles.noDataFoundContainer}`}>
        <NoDataFound title='No Users found' subTitle={<span>No user matches the current filters.</span>}>
          {canInvite && (
            <Button
              label='Invite users'
              onClick={() => onClickAddUser()}
              color={RICH_BLACK}
              backgroundColor={WHITE}
              hoverEffect={DULLS_BACKGROUND_COLOR}
              paddingClass={commonStyles.smallButtonPadding}
              textClass={typographyStyles.desktopButtonSmall}
              platformaticIcon={{ iconName: 'AddUserIcon', color: RICH_BLACK }}
              bordered={false}
            />
          )}
        </NoDataFound>
      </div>
    )
  }

  return (
    <div className={`${styles.container} ${teamsStyles.table}`}>
      <table>
        <thead>
          <tr>
            <th>User</th>
            <th>Email</th>
            <th>Status</th>
            <th>Global role</th>
            <th>Teams</th>
            <th>Effective access</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.map((user) => {
            const pending = user.joined === false
            const reason = protectedAccountReason(user, loggedUser, superAdminCount)
            return (
              <tr className={teamsStyles.clickableRow} key={user.id} onClick={() => onClickOpen(user)} data-testid='user-row'>
                <td className={pending ? '' : typographyStyles.textWhite}>{pending ? '-' : (user.username || '-')}</td>
                <td>{user.email || '-'}</td>
                <td>
                  <span className={pending ? typographyStyles.textWarningYellow : ''}>{userStatus(user)}</span>
                  {pending && isDeliveryRetryable(user.invitation) && (
                    <span className={typographyStyles.textErrorRed}> ({deliveryLabel(user.invitation)})</span>
                  )}
                </td>
                <td>{roleLabel(user.role)}</td>
                <td>{user.teamsCount > 0 ? user.teamsCount : '-'}</td>
                <td data-testid='user-access-summary'>{accessSummary(user)}</td>
                <td onClick={(event) => event.stopPropagation()}>
                  <div className={teamsStyles.actions}>
                    <Button
                      type='button'
                      label='Access'
                      onClick={() => onClickOpen(user)}
                      color={WHITE}
                      backgroundColor={TRANSPARENT}
                      textClass={typographyStyles.desktopButtonSmall}
                      paddingClass={commonStyles.smallButtonPadding}
                      platformaticIcon={{ iconName: 'UserRoleIcon', size: SMALL, color: WHITE }}
                    />
                    <span title={reason ?? ''}>
                      <Button
                        type='button'
                        label='Remove'
                        onClick={() => onClickRemove(user)}
                        disabled={reason !== null}
                        color={ERROR_RED}
                        backgroundColor={TRANSPARENT}
                        textClass={typographyStyles.desktopButtonSmall}
                        paddingClass={commonStyles.smallButtonPadding}
                        platformaticIcon={{ iconName: 'UserRemoveIcon', size: SMALL, color: ERROR_RED }}
                      />
                    </span>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export default TableUsers
