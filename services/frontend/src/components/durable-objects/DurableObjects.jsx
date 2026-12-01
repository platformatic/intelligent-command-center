import React from 'react'
import { useSearchParams } from 'react-router-dom'
import { TabbedWindow, Icons } from '@platformatic/ui-components'
import { MEDIUM, WHITE } from '@platformatic/ui-components/src/components/constants'
import ExperimentalTag from '@platformatic/ui-components/src/components/ExperimentalTag'

import NoDataFound from '~/components/ui/NoDataFound'
import DataNotice from './DataNotice'
import NamespacesTable from './NamespacesTable'
import DeploymentsTable from './DeploymentsTable'
import SummaryBox from './SummaryBox'
import { useDurableObjects } from './useDurableObjects'
import { useMembers } from './useMembers'
import { useClasses } from './useClasses'
import { formatBytes, formatCount, formatPercent, formatRate, hasDurableObjects, mergeNamespaces } from './utils'

import styles from './DurableObjects.module.css'
import typographyStyles from '~/styles/Typography.module.css'
import commonStyles from '~/styles/CommonStyles.module.css'

export default function DurableObjects ({ applicationId, services }) {
  // The tab is in the address, so that the page of a pod can lead back to the deployments
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'deployments' ? 'deployments' : 'namespaces'
  const setTab = (key) => setSearchParams(key === 'deployments' ? { tab: key } : {}, { replace: true })
  const data = useDurableObjects(applicationId)
  const { versions, metrics, loading, error } = data
  // The members are read only while the deployments are shown: one pod answers for all
  const { members, error: membersError } = useMembers(applicationId, tab === 'deployments')

  // Every class, also one with nothing in memory: one pod answers for all. The cards above both tabs count them.
  const { classes, complete } = useClasses(applicationId)
  const { namespaces, totalObjects } = mergeNamespaces(metrics?.namespaces, classes)
  const pods = metrics?.pods ?? []
  const totals = metrics?.totals ?? {}
  const versionRows = versions?.versions ?? []
  const active = versionRows.find(version => version.status === 'active')
  const retiring = versionRows.filter(version => version.status === 'draining' || version.status === 'pending-expire')
  const none = !loading && !hasDurableObjects(services) && namespaces.length === 0 && versionRows.length === 0

  function renderBody () {
    if (loading) {
      return <p className={styles.loadingText}>Loading Durable Objects...</p>
    }

    if (error) {
      return <NoDataFound fullCentered title='Error loading Durable Objects' subTitle={error} />
    }

    if (none) {
      return <NoDataFound fullCentered title='No Durable Objects' subTitle='This Watt runs no Lavoratore application. Durable Objects appear here once it does.' />
    }

    return (
      <>
        <div className={styles.summary}>
          {/* Without the metrics the numbers are missing, not zero */}
          <SummaryBox title='Namespaces' value={metrics || classes ? namespaces.length : '-'} hint='Durable Object classes' />
          <SummaryBox title='Active objects' value={metrics ? totals.active ?? 0 : '-'} hint={metrics ? `${totalObjects !== null ? `of ${formatCount(totalObjects)}, ` : ''}${totals.hibernated ?? 0} hibernated` : 'metrics unavailable'} />
          <SummaryBox title='Storage' value={metrics ? formatBytes(totals.storageBytes ?? 0) : '-'} hint='SQLite, active objects' />
          <SummaryBox title='Calls / s' value={metrics ? formatRate(totals.callsPerSecond ?? 0) : '-'} hint={metrics ? `${formatPercent(totals.errorRate ?? 0)} errors` : 'metrics unavailable'} />
          <SummaryBox
            title='Active version'
            value={active?.versionLabel ?? '-'}
            hint={active?.approvalGeneration ? `generation ${active.approvalGeneration}${retiring.length > 0 ? `, ${retiring.length} retiring` : ''}` : (versions?.orchestrated === false ? 'not ordered by ICC' : null)}
          />
        </div>

        <DataNotice state={data} />

        {/* TabbedWindow keeps the element its tab rendered when it was selected, which would freeze the numbers: it
            draws the headers only, and the content is rendered here */}
        <TabbedWindow
          tabs={[
            { label: 'Namespaces', key: 'namespaces', component: () => null },
            { label: 'Deployments', key: 'deployments', component: () => null }
          ]}
          keySelected={tab}
          callbackSelected={setTab}
          tabContainerClassName={styles.tabContainer}
          tabContentClassName={styles.tabContent}
          textClassName={`${typographyStyles.desktopOtherOverlineSmall} ${typographyStyles.textWhite} ${styles.customTab}`}
        />
        <div className={styles.content}>
          {tab === 'namespaces' && (metrics || classes || !data.metricsError
            ? <NamespacesTable applicationId={applicationId} namespaces={namespaces} partial={!complete && totalObjects !== null} />
            : <NoDataFound fullCentered title='Metrics unavailable' subTitle='The namespaces are read from the metrics. The deployments are still shown.' />)}
          {tab === 'deployments' && membersError && (
            <p className={`${styles.detailLine} ${styles.warning}`}>The objects placed on the pods are missing: {membersError}</p>
          )}
          {tab === 'deployments' && <DeploymentsTable applicationId={applicationId} versions={versionRows} pods={pods} members={members} orchestrated={versions?.orchestrated !== false} />}
        </div>
      </>
    )
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div className={`${commonStyles.tinyFlexRow} ${commonStyles.itemsCenter}`}>
          <Icons.DatabaseIcon color={WHITE} size={MEDIUM} />
          <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>Durable Objects</p>
          <ExperimentalTag />
        </div>
      </div>
      {renderBody()}
    </div>
  )
}
