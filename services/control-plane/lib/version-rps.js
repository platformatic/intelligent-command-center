'use strict'

const { request } = require('undici')

// Format a millisecond window as a Prometheus range string (e.g. 1800000 -> '30m').
function msToPromWindow (ms) {
  const seconds = Math.floor(ms / 1000)
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`
  return `${seconds}s`
}

// Build a per-version RPS reader against the metrics service. Returns null when
// the metric is unavailable so callers degrade gracefully instead of throwing.
// The metrics service resolves the version label per provider: Kubernetes joins
// the workload through kube-state-metrics, while ECS filters Watt-Extra's
// deploymentVersion metric label.
function createVersionRPS ({ metricsUrl, trafficWindowMs, log }) {
  return async function getVersionRPS ({ applicationId, versionLabel }) {
    const window = msToPromWindow(trafficWindowMs)
    const query = new URLSearchParams({ window, applicationId })
    const url = `${metricsUrl}/versions/${encodeURIComponent(versionLabel)}/rps?${query}`
    const { statusCode, body } = await request(url)
    if (statusCode !== 200) {
      const error = await body.text()
      log?.warn({ applicationId, versionLabel, statusCode, error }, 'failed to query version RPS')
      return null
    }
    const data = await body.json()
    return data.rps
  }
}

module.exports = { msToPromWindow, createVersionRPS }
