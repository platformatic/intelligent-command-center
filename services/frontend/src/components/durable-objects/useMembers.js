import { useCallback, useState } from 'react'
import callApi from '~/api/common'
import { usePolling } from './usePolling'
import { membersByPod } from './utils'

const POLL_INTERVAL = 10000

// The live pods of the Lavoratore applications as Lavoratore has them, by pod:
// the objects placed on each, and the room it has left. One pod answers for
// all of them. null until they are read, and when they cannot be: the numbers
// are then missing, not zero.
export function useMembers (applicationId, enabled = true) {
  const [members, setMembers] = useState(null)
  const [error, setError] = useState(null)

  const load = useCallback(async (isCurrent) => {
    if (!applicationId || !enabled) return

    try {
      const answer = await callApi('control-plane', `applications/${applicationId}/durable-objects/members`, 'GET')
      if (!isCurrent()) return
      setMembers(membersByPod(answer.members))
      setError(null)
    } catch (err) {
      if (!isCurrent()) return
      setMembers(null)
      setError(err.message)
    }
  }, [applicationId, enabled])

  usePolling(load, POLL_INTERVAL)

  return { members, error }
}
