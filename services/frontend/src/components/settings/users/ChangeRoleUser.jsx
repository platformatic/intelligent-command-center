import React, { useState } from 'react'
import { MARGIN_0, OPACITY_30, TRANSPARENT, WHITE, DULLS_BACKGROUND_COLOR, RICH_BLACK } from '@platformatic/ui-components/src/components/constants'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import { Button, HorizontalSeparator } from '@platformatic/ui-components'
import { ROLE_SUPER_ADMIN, ROLE_USER } from '~/ui-constants'

// Confirms a global role change. There are only two global roles: access to
// Watts comes from team memberships, so this is either "Make super-admin" or
// "Revert to user".
function ChangeRoleUser ({
  username = '-',
  currentRole = ROLE_USER,
  onClickCancel = () => {},
  onClickConfirm = () => {}
}) {
  const [changing, setChanging] = useState(false)
  const promote = currentRole !== ROLE_SUPER_ADMIN
  const newRole = promote ? ROLE_SUPER_ADMIN : ROLE_USER

  async function onConfirm () {
    setChanging(true)
    await onClickConfirm(newRole)
  }

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`}>
      <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite} ${commonStyles.fullWidth}`}>
        {promote
          ? (
            <>
              <span className={typographyStyles.opacity70}>You are about to make </span>{username}<span className={typographyStyles.opacity70}> a super-admin.</span>
              <br /><br />
              <span className={typographyStyles.opacity70}>The account will gain admin access to every Watt, including future Watts, and to user, team and system management.</span>
            </>
            )
          : (
            <>
              <span className={typographyStyles.opacity70}>You are about to revert </span>{username}<span className={typographyStyles.opacity70}> to a regular user.</span>
              <br /><br />
              <span className={typographyStyles.opacity70}>The account will keep only the access its teams grant, and will lose user, team and system management.</span>
            </>
            )}
      </p>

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
          label={changing ? 'Changing role...' : (promote ? 'Make super-admin' : 'Revert to user')}
          onClick={onConfirm}
          color={RICH_BLACK}
          backgroundColor={WHITE}
          hoverEffect={DULLS_BACKGROUND_COLOR}
          disabled={changing}
          bordered={false}
        />
      </div>
    </div>
  )
}

export default ChangeRoleUser
