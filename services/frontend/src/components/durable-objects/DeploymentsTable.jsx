import React, { useState } from 'react'
import { Link, generatePath } from 'react-router-dom'
import NoDataFound from '~/components/ui/NoDataFound'
import { DURABLE_OBJECTS_POD_PATH } from '~/paths'
import StatusPill from './StatusPill'
import { drainingPods, formatBytes, formatCount, formatRate, formatRelativeTime, podState, summarizeDrain, sumOfPods } from './utils'
import styles from './DurableObjects.module.css'

// The pods of a version: how many are promoted, and how many of the active
// version move their objects away, i.e. are being removed by a scale down
function Promotion ({ version, orchestrated, members }) {
  if (version.status === 'expired') return <span className={styles.muted}>-</span>
  if (version.pods.length === 0) return <span className={styles.muted}>no pods</span>

  // ICC promotes the pods only when it orders the deployments: without it there is no promotion to count or to wait for
  if (version.status !== 'active' || !orchestrated) {
    return <span className={styles.muted}>{version.pods.length} {version.pods.length === 1 ? 'pod' : 'pods'}</span>
  }

  const promoted = version.pods.filter(pod => pod.promoted).length
  const all = promoted === version.pods.length
  const draining = drainingPods(version, members).length

  return (
    <div>
      <span className={`${styles.number} ${all ? '' : styles.warning}`}>{promoted} / {version.pods.length} promoted</span>
      {draining > 0 && <span className={styles.muted}>, {draining} draining</span>}
      {!all && (
        <div className={styles.pods}>
          {version.pods.filter(pod => !pod.promoted).map(pod => (
            <div className={styles.pod} key={pod.id}>
              <span className={`${styles.dot} ${styles.dotYellow}`} />
              <span className={styles.mono}>{pod.id}</span>
              <span className={styles.muted}>waiting for the promotion</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Drain ({ version }) {
  const drain = summarizeDrain(version)
  if (!drain.status) return <span className={styles.muted}>-</span>

  return (
    <div>
      <StatusPill status={drain.status} />
      {drain.status === 'waiting' && <div className={styles.detailLine}>The pods have not answered yet</div>}
      {drain.status !== 'waiting' && (
        <div className={styles.detailLine}>
          {drain.moved} moved{drain.remaining > 0 ? `, ${drain.remaining} left` : ''}{drain.failed > 0 ? `, ${drain.failed} failed` : ''}
        </div>
      )}
      {drain.blocked > 0 && (
        <div className={`${styles.detailLine} ${styles.warning}`}>
          {drain.blocked} without a member to move to{drain.namespaces.length > 0 ? `: ${drain.namespaces.join(', ')}` : ''}
        </div>
      )}
      {drain.status === 'overdue' && (
        <div className={`${styles.detailLine} ${styles.error}`}>Past its max-alive time: kept until its objects are moved, or expired by hand</div>
      )}
      {drain.pods.filter(pod => pod.error).map(pod => (
        <div className={`${styles.detailLine} ${styles.error}`} key={pod.id}>{pod.id}: {pod.error}</div>
      ))}
    </div>
  )
}

// The pods of a version, each with a link to its page, where its objects are
function Pods ({ applicationId, version, metrics, members, orchestrated }) {
  const pods = [...version.pods].sort((a, b) => a.id.localeCompare(b.id))

  return (
    <table className={styles.nested}>
      <thead>
        <tr>
          <th>Pod</th>
          <th>State</th>
          <th>Placed</th>
          <th>Active</th>
          <th>Hibernated</th>
          <th>Storage</th>
          <th>Calls / s</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {pods.map(pod => {
          const numbers = metrics.get(pod.id)
          const member = members?.get(pod.id) ?? null

          return (
            <tr key={pod.id}>
              <td className={styles.mono}>{pod.id}</td>
              <td><StatusPill status={podState(version, pod, orchestrated, member)} /></td>
              <td className={styles.number}>{formatCount(member?.placed)}</td>
              <td className={styles.number}>{numbers?.active ?? '-'}</td>
              <td className={styles.number}>{numbers?.hibernated ?? '-'}</td>
              <td className={styles.number}>{numbers ? formatBytes(numbers.storageBytes) : '-'}</td>
              <td className={styles.number}>{numbers ? formatRate(numbers.callsPerSecond) : '-'}</td>
              <td>
                <Link className={styles.viewDetails} to={generatePath(DURABLE_OBJECTS_POD_PATH, { applicationId, podId: pod.id })}>View details &rarr;</Link>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

// members are the pods as Lavoratore has them, by pod, null when they could
// not be read: the objects placed are then missing, not zero
export default function DeploymentsTable ({ applicationId, versions, pods = [], members = null, orchestrated }) {
  // The active version is open unless it was closed by hand
  const [toggled, setToggled] = useState({})
  const metrics = new Map()
  for (const pod of pods) metrics.set(pod.id, pod)

  function isOpen (version) {
    return toggled[version.versionLabel] ?? version.status === 'active'
  }

  function toggle (version) {
    setToggled({ ...toggled, [version.versionLabel]: !isOpen(version) })
  }

  if (versions.length === 0) {
    return (
      <NoDataFound
        fullCentered
        title='No versions'
        subTitle={orchestrated
          ? 'No version of this Watt running Durable Objects is recorded yet.'
          : 'Skew protection is off: ICC does not order the deployments of the Durable Objects.'}
      />
    )
  }

  return (
    <div className={styles.table}>
      <table>
        <thead>
          <tr>
            <th>Version</th>
            <th>Status</th>
            <th>Generation</th>
            {/* Placed: the objects whose pod is one of the version, in memory or not. Active: those in memory. */}
            <th>Placed</th>
            <th>In memory</th>
            <th>Pods</th>
            <th>Drain</th>
            <th>Deployed</th>
          </tr>
        </thead>
        <tbody>
          {versions.map(version => {
            const expandable = version.pods.length > 0
            const open = expandable && isOpen(version)

            return (
              <React.Fragment key={version.versionLabel}>
                <tr
                  className={expandable ? styles.clickableRow : ''}
                  onClick={expandable ? () => toggle(version) : undefined}
                  aria-expanded={expandable ? open : undefined}
                >
                  <td className={styles.name}>
                    <span className={`${styles.chevron} ${open ? styles.chevronOpen : ''} ${expandable ? '' : styles.chevronHidden}`} />
                    {version.versionLabel}
                  </td>
                  <td><StatusPill status={version.status} /></td>
                  <td className={styles.number}>{version.approvalGeneration ?? <span className={styles.muted}>-</span>}</td>
                  <td className={styles.number}>{formatCount(sumOfPods(version, members, 'placed'))}</td>
                  <td className={styles.number}>{formatCount(sumOfPods(version, metrics, 'active'))}</td>
                  <td><Promotion version={version} orchestrated={orchestrated} members={members} /></td>
                  <td><Drain version={version} /></td>
                  <td className={styles.muted}>{formatRelativeTime(version.createdAt)}</td>
                </tr>
                {open && (
                  <tr className={styles.nestedRow}>
                    <td colSpan={8}><Pods applicationId={applicationId} version={version} metrics={metrics} members={members} orchestrated={orchestrated} /></td>
                  </tr>
                )}
              </React.Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
