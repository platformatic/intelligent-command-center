import React from 'react'
import ExperimentalTag from '@platformatic/ui-components/src/components/ExperimentalTag'
import { Link, useParams, useRouteLoaderData, generatePath } from 'react-router-dom'

import { DURABLE_OBJECTS_PATH } from '~/paths'
import DataNotice from './DataNotice'
import ObjectsBrowser from './ObjectsBrowser'
import StatusPill from './StatusPill'
import SummaryBox from './SummaryBox'
import { useDurableObjects } from './useDurableObjects'
import { useMembers } from './useMembers'
import { formatBytes, formatCount, formatPercent, formatRate, podState, summarizeDrain } from './utils'

import styles from './DurableObjects.module.css'
import typographyStyles from '~/styles/Typography.module.css'

// What a draining pod did so far, from the answers of the drain of its version
function drainLine (version, podId) {
  const drain = summarizeDrain(version).pods.find(candidate => candidate.id === podId)
  if (!drain) return null

  return `${drain.moved} moved${drain.remaining > 0 ? `, ${drain.remaining} left` : ''}${drain.failed > 0 ? `, ${drain.failed} failed` : ''}${drain.blocked > 0 ? `, ${drain.blocked} without a pod to move to` : ''}`
}

// A pod and the objects it holds: the active and the hibernated ones, asked
// to the pod itself
export default function PodDetail () {
  const { application } = useRouteLoaderData('appRoot')
  const { podId } = useParams()
  const applicationId = application?.id

  const data = useDurableObjects(applicationId)
  const { versions, metrics, loading } = data
  const { members, error: membersError } = useMembers(applicationId)

  const version = (versions?.versions ?? []).find(candidate => candidate.pods.some(pod => pod.id === podId))
  const pod = version?.pods.find(candidate => candidate.id === podId)
  const numbers = (metrics?.pods ?? []).find(candidate => candidate.id === podId)
  const member = members?.get(podId) ?? null
  const state = version && pod ? podState(version, pod, versions?.orchestrated !== false, member) : null
  const draining = state === 'draining' || version?.status === 'draining'
  const deployments = `${generatePath(DURABLE_OBJECTS_PATH, { applicationId })}?tab=deployments`

  // How full the pod is: what it can still take in memory, which is what the autoscaler looks at
  function renderRoom () {
    if (!member) return <SummaryBox title='Room in memory' value='-' hint={membersError ? 'unavailable' : null} />

    const hint = `${formatCount(member.placed)} placed${member.saturation !== null ? `, saturation ${formatPercent(member.saturation)}` : ''}`
    return <SummaryBox title='Room in memory' value={member.room === null ? 'No cap' : formatCount(member.room)} hint={hint} />
  }

  return (
    <div className={styles.container}>
      <Link className={styles.backLink} to={deployments}>&larr; Deployments</Link>

      <div className={styles.header}>
        <div>
          <div className={styles.titleRow}>
            <p className={`${typographyStyles.desktopBodyLargeSemibold} ${typographyStyles.textWhite}`}>{podId}</p>
            <ExperimentalTag />
          </div>
          <p className={styles.subtitle}>
            {version ? `Pod of the version ${version.versionLabel}` : loading ? 'Pod' : 'This pod is not running any more'}
          </p>
        </div>
      </div>

      <div className={styles.summary}>
        <SummaryBox title='State' value={state ? <StatusPill status={state} /> : '-'} hint={draining && version ? drainLine(version, podId) : null} />
        <SummaryBox title='Active objects' value={numbers?.active ?? '-'} hint={numbers ? `${numbers.hibernated ?? 0} hibernated` : null} />
        <SummaryBox title='Storage' value={formatBytes(numbers?.storageBytes)} hint='SQLite, active objects' />
        <SummaryBox title='Calls / s' value={formatRate(numbers?.callsPerSecond)} hint='last 2 minutes' />
        {renderRoom()}
      </div>

      <DataNotice state={data} />

      {/* Not asked once the pod is known to be gone */}
      {(loading || version) && (
        <ObjectsBrowser
          key={podId}
          applicationId={applicationId}
          path={applicationId ? `applications/${applicationId}/durable-objects/pods/${encodeURIComponent(podId)}/objects` : null}
          showNamespace
          empty='No object in memory. An object which is not used is evicted, and is on no pod until its next call.'
        />
      )}
    </div>
  )
}
