import React, { useState } from 'react'
import styles from './CachedEntryDependentsPanelBlock.module.css'
import OriginLine from './OriginLine'
export default function CachedEntryDependentsPanelBlock ({
  dependents = []
}) {
  // The origin rows are collapsible like the main list, but this block does
  // not share that list's state: keep which origins are open here, or the
  // arrow on each row is drawn and does nothing.
  const [expandedOrigins, setExpandedOrigins] = useState([])
  const httpCacheEntries = {}

  function toggleOrigin (origin) {
    setExpandedOrigins((current) => (
      current.includes(origin)
        ? current.filter((item) => item !== origin)
        : [...current, origin]
    ))
  }

  dependents.forEach((entry) => {
    const newValue = { ...entry }
    if (entry.kind === 'HTTP_CACHE') {
      if (httpCacheEntries[entry.origin] === undefined) {
        httpCacheEntries[entry.origin] = []
      }
      httpCacheEntries[entry.origin].push(newValue)
    }
  })

  return (
    <div className={styles.container}>
      <div className={styles.title}>
        Dependant HTTP Cache Entries
      </div>
      <div className={styles.contentWrapper}>
        <div className={`${styles.content}`}>
          <div className={styles.entries}>
            <div className={`${styles.originList}`}>
              {Object.keys(httpCacheEntries).map((origin) => <OriginLine
                key={origin}
                name={origin}
                kind='HTTP_CACHE'
                entries={httpCacheEntries[origin]}
                showCheckbox={false}
                showDetailIcon={false}
                expanded={expandedOrigins.includes(origin)}
                onToggleExpand={() => toggleOrigin(origin)}
                                                             />)}
            </div>
          </div>
        </div>

      </div>

    </div>
  )
}
