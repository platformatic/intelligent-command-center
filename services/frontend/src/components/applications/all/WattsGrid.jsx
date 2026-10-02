import React, { useEffect, useState } from 'react'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'
import styles from './WattsGrid.module.css'
import { LoadingSpinnerV2, SearchBarV2 } from '@platformatic/ui-components'
import WattCard from './WattCard'
import NoDataFound from '~/components/ui/NoDataFound'
import { MEDIUM, WHITE } from '@platformatic/ui-components/src/components/constants'
import Icons from '@platformatic/ui-components/src/components/icons'
import { getApplicationsWithMetadata } from '../../../api'
import useSubscribeToUpdates from '~/hooks/useSubscribeToUpdates'
import useICCStore from '~/useICCStore'

export default function WattsGrid () {
  const [allApplications, setAllApplications] = useState([])
  const [innerLoading, setInnerLoading] = useState(true)
  const [filteredApplications, setFilteredApplications] = useState([])
  const [search, setSearch] = useState('')
  // Bumped when a refresh finds different grants: reload the visible Watts.
  const accessVersion = useICCStore((state) => state.accessVersion)
  // Watts that just answered 403 leave the grid before the reload completes.
  const forbiddenApplicationIds = useICCStore((state) => state.forbiddenApplicationIds)
  const canReadAllApps = useICCStore((state) => state.canReadAllApps())

  const { readyState, lastMessage } = useSubscribeToUpdates('applications')

  useEffect(() => {
    if (lastMessage !== null) {
      const message = JSON.parse(lastMessage.data)
      switch (message.type) {
        case 'application-created':
        case 'application-state-created':
        case 'deployment-created':
        case 'application-deleted':
        case 'application-restored':
          loadApplications()
          break
        default:
          break
      }
    }
  }, [lastMessage, readyState])

  async function loadApplications () {
    // The backend returns only the Watts the user can read; no second
    // client-side grant filter here.
    const applications = await getApplicationsWithMetadata()
    setAllApplications([...applications])
    setInnerLoading(false)
    // const lastGeneration = await getLastStartedGeneration()
    // setEnableSidebarFirstLevel(lastGeneration?.mainIteration !== 0)
  }
  useEffect(() => {
    loadApplications()
  }, [accessVersion])

  // apply filters to the loaded applications
  useEffect(() => {
    if (allApplications.length > 0) {
      setInnerLoading(false)
    }
    setFilteredApplications(filterWatts(allApplications, forbiddenApplicationIds, search))
  }, [allApplications, search, forbiddenApplicationIds])

  return (
    <WattsGridView
      loading={innerLoading}
      applications={allApplications}
      filteredApplications={filteredApplications}
      canReadAllApps={canReadAllApps}
      onClearSearch={() => setSearch('')}
      onChangeSearch={(value) => setSearch(value)}
    />
  )
}

// The backend already returns only the Watts the user can read. This drops
// the ones that just answered 403 (until the reload) and applies the search.
export function filterWatts (applications, forbiddenApplicationIds = [], search = '') {
  const query = (search ?? '').toLowerCase()
  const out = []
  for (const application of applications) {
    if (forbiddenApplicationIds.includes(application.id)) continue
    if (query && !application.name.toLowerCase().includes(query)) continue
    out.push(application)
  }
  return out
}

export function WattsGridView ({
  loading = false,
  applications = [],
  filteredApplications = [],
  canReadAllApps = true,
  onClearSearch = () => {},
  onChangeSearch = () => {}
}) {
  const innerLoading = loading
  const allApplications = applications

  function renderComponent () {
    if (innerLoading) {
      return (
        <LoadingSpinnerV2
          loading={innerLoading}
          applySentences={{
            containerClassName: `${commonStyles.mediumFlexBlock} ${commonStyles.itemsCenter}`,
            sentences: [{
              style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`,
              text: 'Loading your watts...'
            }, {
              style: `${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`,
              text: 'This process will just take a few seconds.'
            }]
          }}
          containerClassName={styles.loadingSpinner}
          spinnerProps={{ size: 40, thickness: 3 }}
        />
      )
    }

    if (allApplications.length === 0) {
      // A user without an all-Watts grant sees only the Watts assigned to
      // their teams, so an empty list usually means no assignment yet.
      if (!canReadAllApps) {
        return (
          <NoDataFound
            title='No Watts assigned to your teams'
            subTitle={<span>You can see a Watt once it is assigned to one of your teams.<br />Ask a super-admin to add you to a team or to assign Watts to your teams.</span>}
          />
        )
      }
      return (
        <NoDataFound title='No watts found' subTitle={<span>There are no existing watts yet.</span>} />
      )
    }
    return (
      <div className={styles.content}>
        <div className={styles.filtersContainer}>
          <SearchBarV2
            placeholder='Search by Watt name'
            onClear={onClearSearch}
            onChange={onChangeSearch}
            inputTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}
            paddingClass={styles.searchBarPaddingClass}
          />
        </div>
        {filteredApplications.length === 0 && (
          <div className={`${commonStyles.smallFlexBlock} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${commonStyles.justifyCenter} ${styles.noDataFoundContainer}`}>
            <Icons.NoResultsIcon color={WHITE} size={MEDIUM} />
            <div className={`${commonStyles.miniFlexBlock} ${commonStyles.itemsCenter} ${commonStyles.fullWidth} ${commonStyles.justifyCenter}`}>
              <p className={`${typographyStyles.desktopBody} ${typographyStyles.textWhite}`}>No results found</p>
              <p className={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite} ${typographyStyles.opacity70}`}>There are no results for your search.</p>
            </div>
          </div>
        )}
        {filteredApplications.length > 0 && (
          <div className={styles.gridContainer}>
            {filteredApplications.map(application => (
              <WattCard
                key={`${application.id}`}
                {...application}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={`${styles.container}`}>
      {renderComponent()}
    </div>
  )
}
