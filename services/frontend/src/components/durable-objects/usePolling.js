import { useCallback, useEffect, useRef } from 'react'
import { useInterval } from '~/hooks/useInterval'
import { createPoller } from './poller'

// Runs `run` now, again whenever it changes, i.e. when its query does, and at
// every interval: see createPoller for the order of the requests. run is an
// async function receiving isCurrent(), to be checked before applying an answer.
export function usePolling (run, interval) {
  const poller = useRef(null)
  poller.current ??= createPoller()

  const tick = useCallback(() => poller.current.poll(run), [run])

  useEffect(() => {
    poller.current.invalidate()
    tick()
  }, [tick])

  useInterval(tick, interval)
}
