import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ERROR_RED, MARGIN_0, OPACITY_30, TRANSPARENT, WHITE, DULLS_BACKGROUND_COLOR } from '@platformatic/ui-components/src/components/constants'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import { Button, HorizontalSeparator } from '@platformatic/ui-components'
import { archiveApplication } from '~/api'
import { useCanWriteApp } from '~/hooks/usePermissions'

function RemoveApplication ({ applicationId = '' }) {
  const [removing, setRemoving] = useState(false)
  const navigate = useNavigate()
  const canWrite = useCanWriteApp(applicationId)

  async function onClickRemove () {
    setRemoving(true)
    try {
      await archiveApplication(applicationId)
      navigate('/')
    } catch (err) {
      setRemoving(false)
    }
  }

  return (
    <div className={`${commonStyles.mediumFlexBlock} ${commonStyles.fullWidth}`}>
      <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite} ${commonStyles.fullWidth}`}>
        <span className={`${typographyStyles.opacity70}`}>This will remove the application from ICC.</span><br /><br />
        <span className={`${typographyStyles.opacity70}`}>If it is redeployed to the cluster, it will reappear automatically.</span>
      </p>
      <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />
      <div className={`${commonStyles.smallFlexRow} ${commonStyles.fullWidth} ${commonStyles.justifyBetween}`}>
        <Button
          type='button'
          label='Cancel'
          onClick={() => navigate(-1)}
          color={WHITE}
          backgroundColor={TRANSPARENT}
          textClass={typographyStyles.desktopButtonSmall}
          paddingClass={commonStyles.smallButtonPadding}
        />
        <Button
          type='button'
          textClass={typographyStyles.desktopButtonSmall}
          paddingClass={commonStyles.smallButtonPadding}
          label={removing ? 'Removing...' : 'Remove Watt'}
          onClick={onClickRemove}
          color={WHITE}
          backgroundColor={ERROR_RED}
          hoverEffect={DULLS_BACKGROUND_COLOR}
          disabled={removing || !canWrite}
          bordered={false}
        />
      </div>
    </div>
  )
}

export default RemoveApplication
