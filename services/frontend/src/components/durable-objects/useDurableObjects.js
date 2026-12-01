import { useCallback, useState } from 'react'
import callApi from '~/api/common'
import { usePolling } from './usePolling'

const POLL_INTERVAL = 5000

// The versions, from the control plane, and the numbers of the classes and of
// the pods, from the metrics. Each has its own error: either can fail without
// hiding the other, since the versions do not need Prometheus. What was read
// is kept when a refresh fails, with the error and the time it was read, so
// that the page can say that its numbers are missing or old instead of
// showing zeros or passing old numbers for current ones.
export function useDurableObjects (applicationId) {
  const [versions, setVersions] = useState(null)
  const [metrics, setMetrics] = useState(null)
  const [versionsError, setVersionsError] = useState(null)
  const [metricsError, setMetricsError] = useState(null)
  const [metricsUpdatedAt, setMetricsUpdatedAt] = useState(null)
  const [loading, setLoading] = useState(true)

  // isCurrent: the answer of a request of another application is dropped. A poll does not supersede the request
  // running, see usePolling.
  const load = useCallback(async (isCurrent) => {
    if (!applicationId) return

    const [versionsResult, metricsResult] = await Promise.allSettled([
      callApi('control-plane', `applications/${applicationId}/durable-objects`, 'GET'),
      callApi('metrics', `apps/${applicationId}/durable-objects`, 'GET')
    ])

    if (!isCurrent()) return

    if (versionsResult.status === 'fulfilled') {
      setVersions(versionsResult.value)
      setVersionsError(null)
    } else {
      setVersionsError(versionsResult.reason?.message ?? 'The request failed')
    }

    if (metricsResult.status === 'fulfilled') {
      setMetrics(metricsResult.value)
      setMetricsError(null)
      setMetricsUpdatedAt(Date.now())
    } else {
      setMetricsError(metricsResult.reason?.message ?? 'The request failed')
    }

    setLoading(false)
  }, [applicationId])

  usePolling(load, POLL_INTERVAL)

  // Nothing to show at all: both failed, and nothing was read before
  const error = versionsError && metricsError && !versions && !metrics ? versionsError : null

  return { versions, metrics, loading, error, versionsError, metricsError, metricsUpdatedAt }
}
