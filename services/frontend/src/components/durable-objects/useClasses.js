import { useCallback, useState } from 'react'
import callApi from '~/api/common'
import { usePolling } from './usePolling'

const POLL_INTERVAL = 10000

// The classes of the Lavoratore applications, with the number of the objects
// of each: every class, also one with nothing in memory, which the metrics do
// not have. One pod answers for all of them. null until they are read, when
// they cannot be, and when Lavoratore predates the read: the namespaces are
// then those of the metrics alone. complete is false when a pod does not write
// the index of the objects: the totals are then lower bounds.
export function useClasses (applicationId, enabled = true) {
  const [classes, setClasses] = useState(null)
  const [complete, setComplete] = useState(true)

  const load = useCallback(async (isCurrent) => {
    if (!applicationId || !enabled) return

    try {
      const answer = await callApi('control-plane', `applications/${applicationId}/durable-objects/classes`, 'GET')
      if (!isCurrent()) return
      setClasses(answer.supported ? answer.classes : null)
      setComplete(!answer.supported || answer.complete !== false)
    } catch (err) {
      if (!isCurrent()) return
      // The table still has the namespaces of the metrics
      console.warn(`The classes of the Durable Objects could not be read: ${err.message}`)
      setClasses(null)
    }
  }, [applicationId, enabled])

  usePolling(load, POLL_INTERVAL)

  return { classes, complete }
}
