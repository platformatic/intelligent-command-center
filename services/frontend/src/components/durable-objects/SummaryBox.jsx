import React from 'react'
import styles from './DurableObjects.module.css'

export default function SummaryBox ({ title, value, hint = null }) {
  return (
    <div className={styles.summaryBox}>
      <div className={styles.summaryTitle}>{title}</div>
      <div className={`${styles.summaryValue} ${styles.number}`}>{value}</div>
      {hint && <div className={styles.summaryHint}>{hint}</div>}
    </div>
  )
}
