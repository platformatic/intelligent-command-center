import React from 'react'
import { useNavigate } from 'react-router-dom'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import styles from './ErrorComponent.module.css'
import Icons from '@platformatic/ui-components/src/components/icons'
import { ANTI_FLASH_WHITE, DULLS_BACKGROUND_COLOR, LARGE, RICH_BLACK, WHITE } from '@platformatic/ui-components/src/components/constants'
import { Button } from '@platformatic/ui-components'
import AccessWatcher from '~/layout/AccessWatcher'

// Shown when the backend answers 403 for a Watt: it is not assigned to any
// of the user's teams, or the access was removed. With `watch` (used on the
// route error page, which replaces the layout and its watcher) grants stay
// fresh, so the page recovers on its own if access is granted again.
function NoAccess ({
  title = 'You do not have access to this Watt',
  message = 'It is not assigned to any of your teams, or your access was removed. Ask a super-admin to add you to a team that covers it.',
  watch = false
}) {
  const navigate = useNavigate()
  return (
    <div className={styles.container} data-testid='no-access'>
      {watch && <AccessWatcher />}
      <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth} ${commonStyles.itemsCenter}`}>
        <Icons.AlertIcon size={LARGE} color={WHITE} />
        <div className={`${commonStyles.tinyFlexBlock} ${commonStyles.fullWidth} ${commonStyles.justifyCenter}`}>
          <p className={`${typographyStyles.desktopBodyLarge} ${typographyStyles.textWhite} ${typographyStyles.textCenter} ${commonStyles.fullWidth}`}>
            {title}
          </p>
          <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite} ${typographyStyles.opacity70} ${typographyStyles.textCenter} ${commonStyles.fullWidth}`}>
            {message}
          </p>
        </div>
        <div className={`${styles.buttonContainer} ${commonStyles.fullWidth}`}>
          <Button
            textClass={typographyStyles.desktopButtonSmall}
            label='Back to Watts'
            onClick={() => navigate('/')}
            color={RICH_BLACK}
            backgroundColor={WHITE}
            paddingClass={commonStyles.buttonPadding}
            hoverEffect={DULLS_BACKGROUND_COLOR}
            hoverEffectProperties={{ changeBackgroundColor: ANTI_FLASH_WHITE }}
            bordered={false}
          />
        </div>
      </div>
    </div>
  )
}

export default NoAccess
