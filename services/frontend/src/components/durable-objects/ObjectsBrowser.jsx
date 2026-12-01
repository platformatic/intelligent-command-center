import React, { useEffect, useState } from 'react'
import { SearchBarV2 } from '@platformatic/ui-components'
import Paginator from '~/components/ui/Paginator'
import ObjectsTable from './ObjectsTable'
import { useObjectsPage } from './useObjectsPage'
import { describeObjectsPage, formatCount, pagesOf } from './utils'

import styles from './DurableObjects.module.css'
import typographyStyles from '~/styles/Typography.module.css'

const LIMIT = 20
const SEARCH_DELAY = 300

// The objects of a class, or of a pod, a page at a time, with a search by the
// start of the name, or by a whole ID: the lists have no other search. With
// tabs, the objects of a class: all of them, or those in memory.
export default function ObjectsBrowser ({ applicationId, path, query = {}, tabs = false, showPod = false, showNamespace = false, empty }) {
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')
  const [inMemory, setInMemory] = useState(false)
  const [pageNumber, setPageNumber] = useState(0)
  // The objects of the class, with no search: the answer of the other tab does not count them
  const [all, setAll] = useState(null)

  // The list is asked once the typing stops
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim())
      setPageNumber(0)
    }, SEARCH_DELAY)

    return () => clearTimeout(timer)
  }, [typed])

  const { page, error, loading } = useObjectsPage(path, { ...query, search, inMemory: tabs && inMemory, offset: pageNumber * LIMIT, limit: LIMIT })

  useEffect(() => {
    if (tabs && page && !loading && !inMemory && search === '') setAll(page.total)
  }, [tabs, page, loading, inMemory, search])

  function selectTab (value) {
    setInMemory(value)
    setPageNumber(0)
  }

  const objects = page?.objects ?? []
  const notes = describeObjectsPage(page)
  const pages = pagesOf(page?.total, LIMIT)

  function renderBody () {
    if (!page) {
      return <p className={styles.detailLine}>{error ? `Cannot list the objects: ${error}` : 'Reading the objects...'}</p>
    }

    if (objects.length === 0) {
      // A page past the last one, after objects left the list
      if (pageNumber > 0) return <p className={styles.detailLine}>No object in this page any more.</p>
      if (notes.length > 0) return null
      return <p className={styles.detailLine}>{search !== '' ? `No object whose name starts with "${search}", or whose ID is it.` : empty}</p>
    }

    return <ObjectsTable applicationId={applicationId} objects={objects} showPod={showPod} showNamespace={showNamespace} />
  }

  return (
    <div className={styles.browser}>
      <div className={styles.browserBar}>
        <div className={styles.search}>
          <SearchBarV2
            placeholder='Name starts with, or whole ID'
            onChange={value => setTyped(value ?? '')}
            onClear={() => setTyped('')}
            inputTextClassName={`${typographyStyles.desktopBodySmall} ${typographyStyles.textWhite}`}
          />
        </div>
        {tabs && (
          <div className={styles.windows}>
            <span className={`${styles.window} ${!inMemory ? styles.windowSelected : ''}`} onClick={() => selectTab(false)}>
              All{all !== null ? ` (${formatCount(all)})` : ''}
            </span>
            <span className={`${styles.window} ${inMemory ? styles.windowSelected : ''}`} onClick={() => selectTab(true)}>
              In memory{page ? ` (${formatCount(page.inMemory)})` : ''}
            </span>
          </div>
        )}
        {!tabs && page && <span className={styles.muted}>{formatCount(page.total)} {page.total === 1 ? 'object' : 'objects'}</span>}
      </div>

      {/* What was read stays on the page when a refresh fails */}
      {page && error && <p className={`${styles.detailLine} ${styles.error}`}>Cannot refresh the objects: {error}</p>}
      {notes.map(note => <p className={`${styles.detailLine} ${styles.warning}`} key={note}>{note}</p>)}

      <div className={`${styles.table} ${loading && page ? styles.stale : ''}`}>
        {renderBody()}
      </div>

      {pages > 1 && (
        <div className={styles.pager}>
          <Paginator pagesNumber={pages} onClickPage={setPageNumber} selectedPage={pageNumber} />
        </div>
      )}
    </div>
  )
}
