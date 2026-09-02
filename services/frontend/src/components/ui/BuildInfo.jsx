import React from 'react'
import { Tooltip } from '@platformatic/ui-components'
import typographyStyles from '~/styles/Typography.module.css'
import tooltipStyles from '~/styles/TooltipStyles.module.css'
import styles from './BuildInfo.module.css'

const commitHash = window.ICC_COMMIT_HASH
const version = import.meta.env.VITE_ICC_VERSION

export default function BuildInfo ({ className = '' }) {
  const label = (
    <p className={`${styles.label} ${typographyStyles.desktopBodySmallest} ${typographyStyles.textWhite}`}>
      ICC v{version}{commitHash ? ` (${commitHash.slice(0, 7)})` : ''}
    </p>
  )

  return (
    <div className={className}>
      {commitHash
        ? (
          <Tooltip
            tooltipClassName={tooltipStyles.tooltipDarkStyle}
            content={<span>{commitHash}</span>}
            offset={8}
            immediateActive={false}
          >
            {label}
          </Tooltip>
          )
        : label}
    </div>
  )
}
