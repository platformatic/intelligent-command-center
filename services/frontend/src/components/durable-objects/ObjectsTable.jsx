import React from 'react'
import { Link, generatePath } from 'react-router-dom'
import { DURABLE_OBJECTS_NAMESPACE_PATH, DURABLE_OBJECTS_POD_PATH } from '~/paths'
import StatusPill from './StatusPill'
import { formatBytes, shortId } from './utils'
import styles from './DurableObjects.module.css'

// A page of objects: those of a class, with the pod of each, or those of a
// pod, with the class of each
export default function ObjectsTable ({ applicationId, objects, showPod = false, showNamespace = false }) {
  return (
    <table>
      <thead>
        <tr>
          <th>Object</th>
          {showNamespace && <th>Namespace</th>}
          <th>State</th>
          {showPod && <th>Pod</th>}
          <th>Storage</th>
          <th>WebSockets</th>
        </tr>
      </thead>
      <tbody>
        {objects.map(object => (
          <tr key={`${object.application ?? ''}/${object.className ?? ''}/${object.id}`}>
            <td className={styles.objectCell}>
              {object.name !== null
                ? <span className={styles.name}>{object.name}</span>
                : <span className={styles.muted} title='Reached by its ID only: it has no name'>unnamed</span>}
              <span className={`${styles.mono} ${styles.objectId}`} title={object.id}>{shortId(object.id)}</span>
            </td>
            {showNamespace && (
              <td>
                <Link
                  className={styles.link}
                  to={{
                    pathname: generatePath(DURABLE_OBJECTS_NAMESPACE_PATH, { applicationId, namespace: object.className }),
                    search: object.application ? `?${new URLSearchParams({ service: object.application }).toString()}` : ''
                  }}
                >
                  {object.className}
                </Link>
                {object.internal && <span className={styles.tag} title='Kept by Lavoratore for itself'>internal</span>}
              </td>
            )}
            <td><StatusPill status={object.state} /></td>
            {showPod && (
              <td className={styles.objectCell}>
                {/* An idle object is on no pod until its next call */}
                {object.podId
                  ? (
                    <>
                      <Link className={`${styles.link} ${styles.mono} ${styles.podLink}`} title={object.podId} to={generatePath(DURABLE_OBJECTS_POD_PATH, { applicationId, podId: object.podId })}>{object.podId}</Link>
                      {object.versionLabel && <span className={styles.tag}>{object.versionLabel}</span>}
                    </>
                    )
                  : <span className={styles.muted}>-</span>}
              </td>
            )}
            {/* The size of a hibernated object is not read while it is out of memory */}
            <td className={styles.number}>{formatBytes(object.storageBytes)}</td>
            <td className={styles.number}>{object.webSockets ?? 0}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
