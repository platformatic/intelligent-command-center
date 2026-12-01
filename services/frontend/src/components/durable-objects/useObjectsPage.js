import { useCallback, useState } from 'react'
import callApi from '~/api/common'
import { usePolling } from './usePolling'

const POLL_INTERVAL = 10000

// A page of objects, read from the control plane while somebody looks at it:
// path is the list, of a class or of a pod, and query its filters and its
// offset. One pod is asked for it, whatever the number of the pods. The page
// shown stays while the next one loads, and loading tells that it is not the
// one of the query.
export function useObjectsPage (path, query, enabled = true) {
  const [answer, setAnswer] = useState({ key: null, page: null, error: null })

  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) {
    if (value !== null && value !== undefined && value !== '' && value !== false) params.set(name, String(value))
  }
  const key = `${path}?${params.toString()}`

  const load = useCallback(async (isCurrent) => {
    if (!path || !enabled) return

    try {
      const page = await callApi('control-plane', key, 'GET')
      if (!isCurrent()) return
      setAnswer({ key, page, error: null })
    } catch (err) {
      if (!isCurrent()) return
      // What was read of the same query stays on the page, with the error
      setAnswer(previous => ({ key, page: previous.key === key ? previous.page : null, error: err.message }))
    }
  }, [key, path, enabled])

  usePolling(load, POLL_INTERVAL)

  return { page: answer.page, error: answer.key === key ? answer.error : null, loading: answer.key !== key }
}
