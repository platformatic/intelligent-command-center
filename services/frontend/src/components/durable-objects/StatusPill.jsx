import React from 'react'
import { Tag } from '@platformatic/ui-components'
import { ERROR_RED, MAIN_GREEN, OPACITY_30, TERTIARY_BLUE, WARNING_YELLOW, WHITE } from '@platformatic/ui-components/src/components/constants'
import typographyStyles from '~/styles/Typography.module.css'
import styles from '../recommendations/StatusPill.module.css'

const GREEN = { bg: MAIN_GREEN, textClass: 'textMainGreen' }
const YELLOW = { bg: WARNING_YELLOW, textClass: 'textWarningYellow' }
const RED = { bg: ERROR_RED, textClass: 'textErrorRed' }
const NEUTRAL = { bg: WHITE, textClass: 'textWhite' }
// The colors are the names of the design system: Tag has a background only for those
const BLUE = { bg: TERTIARY_BLUE, textClass: 'textTertiaryBlue' }

// The states of a version, of a pod and of a drain share one palette: green is
// settled, blue is in progress, yellow needs attention, red is failing
const STATUS_COLORS = {
  active: GREEN,
  promoted: GREEN,
  drained: GREEN,
  live: GREEN,
  running: GREEN,
  // An object evicted while its WebSockets stay open, and one which is on no pod
  hibernated: BLUE,
  idle: NEUTRAL,
  starting: BLUE,
  draining: BLUE,
  waiting: BLUE,
  'pending-apply': BLUE,
  staged: NEUTRAL,
  expired: NEUTRAL,
  'pending-expire': YELLOW,
  blocked: YELLOW,
  partial: YELLOW,
  'not promoted': YELLOW,
  overdue: RED,
  failed: RED,
  unreachable: RED
}

export default function StatusPill ({ status }) {
  const config = STATUS_COLORS[status] || NEUTRAL

  return (
    <Tag
      backgroundColor={config.bg}
      text={(status || 'unknown').toUpperCase()}
      color={config.bg}
      bordered={false}
      opaque={OPACITY_30}
      paddingClass={styles.padding}
      fullRounded
      textClassName={`${typographyStyles.desktopOtherOverlineSmallest} ${typographyStyles[config.textClass]}`}
    />
  )
}
