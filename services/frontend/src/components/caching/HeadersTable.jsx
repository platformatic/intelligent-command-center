import React from 'react'
import styles from './HeadersTable.module.css'
export default function HeadersTable ({ headers }) {
  return (
    <div className={styles.table}>
      {Object.keys(headers).flatMap((k) => {
        // A header with multiple values, like set-cookie, takes one line per value
        const values = Array.isArray(headers[k]) ? headers[k] : [headers[k]]

        return values.map((value, i) => (
          <div className={styles.line} key={`${k}-${i}`}>
            <div className={styles.key}>{k}:</div>
            <div className={styles.separator} />
            <div className={styles.value}>{value}</div>
          </div>
        ))
      })}
    </div>
  )
}
