import React from 'react'
import { describeDataState } from './utils'
import styles from './DurableObjects.module.css'

// Says which part of the page is missing or old when one of its sources fails
export default function DataNotice ({ state }) {
  const notes = describeDataState(state)
  if (notes.length === 0) return null

  return (
    <div className={`${styles.note} ${styles.notice}`} role='status'>
      {notes.map(note => <p key={note}>{note}</p>)}
    </div>
  )
}
