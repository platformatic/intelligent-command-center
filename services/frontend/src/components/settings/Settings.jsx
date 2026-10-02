import React, { useEffect, useState } from 'react'
import { WHITE, TRANSPARENT, ACTIVE_AND_INACTIVE_STATUS, SMALL, MARGIN_0, OPACITY_30, MEDIUM } from '@platformatic/ui-components/src/components/constants'
import styles from './Settings.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import Icons from '@platformatic/ui-components/src/components/icons'
import Users from './users/Users'
import Exports from './sync/Exports'
import Imports from './sync/Imports'
import SystemJobs from './system-jobs/SystemJobs'
import { Button, HorizontalSeparator } from '@platformatic/ui-components'
import { callApiGetSyncConfig } from '~/api'
import BuildInfo from '~/components/ui/BuildInfo'
import { useSearchParams } from 'react-router-dom'
import { useIsSuperAdmin } from '~/hooks/usePermissions'

const TABS = ['users', 'sync', 'systemjobs']

// Every tab here (users, sync, system jobs) is super-admin only; the route is
// guarded too.
const Settings = React.forwardRef(({ _ }, ref) => {
  const superAdmin = useIsSuperAdmin()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const [tab, setTab] = useState(TABS.includes(requestedTab) ? requestedTab : 'users')
  const [syncConfig, setSyncConfig] = useState({})
  const [syncEnabled, setSyncEnabled] = useState(false)

  useEffect(() => {
    if (TABS.includes(requestedTab)) setTab(requestedTab)
  }, [requestedTab])

  function selectTab (key) {
    setTab(key)
    setSearchParams({ tab: key }, { replace: true })
  }

  // sync might be not configured (so we don't show the button).
  // If it is configured, we show the button that redirect to import
  // or export depending on the configuration
  useEffect(() => {
    const fetchSyncConfig = async () => {
      if (!superAdmin) return
      const response = await callApiGetSyncConfig()
      setSyncConfig(response)
      const syncEnabled = response?.enabled || false
      setSyncEnabled(syncEnabled)
    }
    fetchSyncConfig()
  }, [])

  const isImport = syncConfig?.enabled && syncConfig?.isImporter

  let SyncPanel = Exports
  let syncTitle = 'Export'
  let iconName = 'ExportIcon'
  if (isImport) {
    SyncPanel = Imports
    syncTitle = 'Import'
    iconName = 'ImportIcon'
  }

  function renderComponent () {
    if (!superAdmin) return null
    switch (tab) {
      case 'sync':
        return syncEnabled ? <SyncPanel key='sync' config={syncConfig} /> : <Users key='users' />
      case 'systemjobs':
        return <SystemJobs key='systemjobs' />
      default:
        return <Users key='users' />
    }
  }

  function renderComponents () {
    if (!superAdmin) return null
    return (
      <div className={`${commonStyles.tinyFlexBlock} ${commonStyles.fullWidth}`}>
        <Button
          label='Users'
          type='button'
          color={WHITE}
          backgroundColor={TRANSPARENT}
          hoverEffect={tab === 'users' ? '' : ACTIVE_AND_INACTIVE_STATUS}
          paddingClass={commonStyles.smallButtonPaddingNoVerticalPadding}
          textClass={`${typographyStyles.desktopButtonSmall} ${typographyStyles.textWhite}`}
          onClick={() => selectTab('users')}
          bordered={false}
          platformaticIcon={{ iconName: 'UserIcon', color: WHITE, size: SMALL }}
        />

        {syncEnabled && (
          <Button
            label={syncTitle}
            type='button'
            color={WHITE}
            backgroundColor={TRANSPARENT}
            hoverEffect={tab === 'sync' ? '' : ACTIVE_AND_INACTIVE_STATUS}
            paddingClass={commonStyles.smallButtonPaddingNoVerticalPadding}
            textClass={`${typographyStyles.desktopButtonSmall} ${typographyStyles.textWhite}`}
            onClick={() => selectTab('sync')}
            bordered={false}
            platformaticIcon={{ iconName, color: WHITE, size: SMALL }}
          />)}

        <Button
          label='System Jobs'
          type='button'
          color={WHITE}
          backgroundColor={TRANSPARENT}
          hoverEffect={tab === 'systemjobs' ? '' : ACTIVE_AND_INACTIVE_STATUS}
          paddingClass={commonStyles.smallButtonPaddingNoVerticalPadding}
          textClass={`${typographyStyles.desktopButtonSmall} ${typographyStyles.textWhite}`}
          onClick={() => selectTab('systemjobs')}
          bordered={false}
          platformaticIcon={{ iconName: 'ScheduledJobSettingsIcon', color: WHITE, size: SMALL }}
        />

      </div>
    )
  }

  return (
    <div className={styles.settingsContainer} ref={ref}>
      <div className={styles.settingsContent}>
        <div className={`${commonStyles.largeFlexRow} ${commonStyles.itemsStart} ${styles.settingsLayout}`}>
          <div className={`${commonStyles.smallFlexBlock} ${commonStyles.itemsCenter} ${styles.settingsLeftContainer}`}>
            <div className={`${commonStyles.tinyFlexRow} ${commonStyles.fullWidth} ${commonStyles.itemsCenter}`}>
              <Icons.GearIcon color={WHITE} size={MEDIUM} />
              <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>Settings</p>
            </div>
            <HorizontalSeparator marginBottom={MARGIN_0} marginTop={MARGIN_0} color={WHITE} opacity={OPACITY_30} />
            {renderComponents()}
            <BuildInfo className={styles.version} />
          </div>
          {renderComponent()}
        </div>
      </div>
    </div>
  )
})

export default Settings
