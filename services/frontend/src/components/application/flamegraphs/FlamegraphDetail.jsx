// this line is needed to avoid eslint errors for <StackDetails /> children prop.
// That should be fixed in the future in react-pprof module.
/* eslint-disable react/no-children-prop */
import React from 'react'
import { useLoaderData } from 'react-router-dom'
import { FullFlameGraph } from 'react-pprof'
import styles from './FlamegraphDetail.module.css'
import Icons from '@platformatic/ui-components/src/components/icons'
import { Button } from '@platformatic/ui-components'
import {
  DULLS_BACKGROUND_COLOR,
  MEDIUM,
  RICH_BLACK,
  SMALL,
  WHITE
} from '@platformatic/ui-components/src/components/constants'
import dayjs from 'dayjs'
import ExperimentalTag from '@platformatic/ui-components/src/components/ExperimentalTag'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import { downloadFlamegraph } from '~/api/flamegraphs'
import { getDayjsTimePattern } from '~/utilities/timeFormat'

export default function FlamegraphDetail () {
  const { flamegraph, profile } = useLoaderData()
  function renderFlamegraphDate () {
    const timePattern = getDayjsTimePattern({ seconds: true })
    return flamegraph.createdAt
      ? `[${dayjs(flamegraph.createdAt).format(`YYYY-MM-DD ${timePattern}`)}]`
      : 'Unknown'
  }
  async function downloadProfile () {
    try {
      await downloadFlamegraph(flamegraph.id)
    } catch (error) {
      console.error(error)
      window.alert('Could not download the flamegraph')
    }
  }
  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <Icons.FlamegraphsIcon size={MEDIUM} color={WHITE} />
        <h1 className={styles.title}>Flamegraph {renderFlamegraphDate()}</h1>
        <span className={styles.serviceName}>{flamegraph.serviceId}</span>
        <ExperimentalTag />
        <div className={styles.headerActions}>
          <Button
            textClass={typographyStyles.desktopButtonSmall}
            paddingClass={commonStyles.smallButtonPadding}
            label='Download'
            onClick={downloadProfile}
            disabled={!profile}
            color={WHITE}
            backgroundColor={RICH_BLACK}
            hoverEffect={DULLS_BACKGROUND_COLOR}
            platformaticIcon={{ iconName: 'DownloadIcon', color: WHITE, size: SMALL }}
          />
        </div>
      </div>
      <div className={styles.content}>
        <div style={{ flex: 1 }}>
          <FullFlameGraph backgroundColor='#090E17' profile={profile} />
        </div>
      </div>
    </div>
  )
}
