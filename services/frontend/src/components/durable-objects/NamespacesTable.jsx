import React from 'react'
import { useNavigate, generatePath } from 'react-router-dom'
import NoDataFound from '~/components/ui/NoDataFound'
import { DURABLE_OBJECTS_NAMESPACE_PATH } from '~/paths'
import { formatBytes, formatCount, formatPercent, formatRate, formatSeconds } from './utils'
import styles from './DurableObjects.module.css'

// partial tells that some pod does not write the index of the objects: the totals can miss objects
export default function NamespacesTable ({ applicationId, namespaces, partial = false }) {
  const navigate = useNavigate()

  if (namespaces.length === 0) {
    return <NoDataFound fullCentered title='No namespaces yet' subTitle='The classes of the Lavoratore applications appear here once a pod answers for them.' />
  }

  return (
    <div className={styles.table}>
      <table>
        <thead>
          <tr>
            <th>Namespace</th>
            <th>Application</th>
            {/* Every object which was ever activated, in memory or not */}
            <th>Total</th>
            <th>Active</th>
            <th>Hibernated</th>
            <th>Storage</th>
            <th>Calls / s</th>
            <th>Errors</th>
            <th>p95 duration</th>
          </tr>
        </thead>
        <tbody>
          {namespaces.map(namespace => (
            <tr
              // Two applications of the Watt can export a class with the same name
              key={`${namespace.service ?? ''}/${namespace.name}`}
              className={styles.clickableRow}
              onClick={() => navigate({
                pathname: generatePath(DURABLE_OBJECTS_NAMESPACE_PATH, { applicationId, namespace: namespace.name }),
                search: namespace.service ? `?${new URLSearchParams({ service: namespace.service }).toString()}` : ''
              })}
            >
              <td className={styles.name}>
                {namespace.name}
                {namespace.internal && <span className={styles.tag} title='Kept by Lavoratore for itself'>internal</span>}
              </td>
              <td className={namespace.service ? '' : styles.muted}>{namespace.service ?? '-'}</td>
              <td className={styles.number}>{formatCount(namespace.total)}</td>
              <td className={styles.number}>{namespace.active}</td>
              <td className={styles.number}>{namespace.hibernated}</td>
              <td className={styles.number}>{formatBytes(namespace.storageBytes)}</td>
              <td className={styles.number}>{formatRate(namespace.callsPerSecond)}</td>
              <td className={`${styles.number} ${namespace.errorRate > 0 ? styles.error : ''}`}>{formatPercent(namespace.errorRate)}</td>
              <td className={styles.number}>{formatSeconds(namespace.p95)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {partial && <p className={`${styles.detailLine} ${styles.warning}`}>Some pods do not record their objects yet: the totals can miss objects.</p>}
    </div>
  )
}
