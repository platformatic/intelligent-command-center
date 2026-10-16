import React from 'react'
import commonStyles from '~/styles/CommonStyles.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import { MEDIUM, OPACITY_100, OPACITY_15, BLACK_RUSSIAN, SMALL, WHITE, TRANSPARENT, WARNING_YELLOW } from '@platformatic/ui-components/src/components/constants'
import { BorderedBox, Icons, PlatformaticIcon } from '@platformatic/ui-components'
import styles from './WattCard.module.css'
import { useNavigate } from 'react-router-dom'
import { getFormattedDate } from '~/utilities/dates'
import { canOpenWatt, hasValidState as hasValidWattState } from './wattCardState.js'

export default function WattCard ({
  id,
  name = '',
  createdAt = '-',
  url = null,
  state = {},
  latestChange = '-',
  isDeployed = true,
  onRemove = () => {}
}) {
  const navigate = useNavigate()

  function handleOpenUrl (event) {
    event.stopPropagation()
    window.open(url, '_blank')
  }

  function handleWattClick () {
    if (canOpenWatt({ isDeployed, state })) {
      navigate(`/watts/${id}`)
    } else {
      window.alert(`Application ${name} is loading...`)
    }
  }

  function hasValidState () {
    return hasValidWattState(state)
  }

  return (
    <BorderedBox
      color={TRANSPARENT}
      backgroundColor={BLACK_RUSSIAN}
      backgroundColorOpacity={OPACITY_100}
      classes={styles.wattGrid}
      backgroundColorOver={WHITE}
      backgroundColorOpacityOver={OPACITY_15}
      onClick={handleWattClick}
      clickable
      internalOverHandling
    >
      <p className={`${commonStyles.tinyFlexRow} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${(isDeployed && !hasValidState()) ? styles.loading : ''}`}>
        <Icons.AppIcon color={WHITE} size={MEDIUM} />
        <span className={`${typographyStyles.desktopBodySemibold} ${typographyStyles.textWhite}`} title={name}>{name}</span>
        {!isDeployed && <Icons.AlertIcon color={WARNING_YELLOW} size={SMALL} />}
      </p>
      <>
        {url && (
          <div className={`${commonStyles.tinyFlexRow} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${styles.smallLeftPadding}`}>
            <span className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}  ${typographyStyles.opacity70}`}>{url}</span>
            <PlatformaticIcon iconName='ExpandIcon' color={WHITE} size={SMALL} onClick={handleOpenUrl} internalOverHandling />
          </div>
        )}
        {!isDeployed && (
          <div className={`${commonStyles.miniFlexBlock} ${commonStyles.fullWidth} ${styles.smallLeftPadding}`}>
            <p className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}`}>No deployments yet!</p>
            <p className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}  ${typographyStyles.opacity70}`}>Deploy with your token to get started.</p>
          </div>
        )}
        {isDeployed && hasValidState() && (
          <div className={`${commonStyles.smallFlexRow} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${styles.smallLeftPadding}`}>
            <p>
              <span className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}  ${typographyStyles.opacity70}`}>Latest change: </span><span className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}`}>{getFormattedDate(latestChange)}</span>
            </p>
          </div>
        )}
        {isDeployed && !hasValidState() && (
          <div className={`${commonStyles.smallFlexRow} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${styles.smallLeftPadding}`}>
            <p className={`${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}  ${typographyStyles.opacity70}`}>Loading...</p>
          </div>
        )}
      </>
    </BorderedBox>
  )
}
