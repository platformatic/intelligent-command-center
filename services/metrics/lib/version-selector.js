'use strict'

const { getVersionInstance } = require('./control-plane')

// The single place that decides HOW a version is selected in a query. The two
// mechanisms are mutually exclusive and neither exists on the other provider:
// Kubernetes joins the workload (`app.kubernetes.io/instance`) through
// kube-state-metrics, which needs nothing from the application, while elsewhere
// the application reports its own `deploymentVersion` label (watt-extra 1.16.0
// and later).
//
// Choosing wrongly does not produce a blank panel, it produces a confident wrong
// answer. Filtering on a label the application never emits returns no series at
// all, and every reader here turns an empty result into 0. For the dashboard
// that is an empty chart; for the draining checker it is 0 rps, and two of those
// expire a version that is still serving pinned requests.
//
// Returns the fragment the query builders expect, so callers spread it in and
// never branch on the provider themselves.
function createVersionSelector ({ provider, log }) {
  const isK8s = provider !== 'ecs'

  return async function selectVersion (controlPlane, appId, versionLabel) {
    if (!versionLabel) return {}
    if (!isK8s) return { deploymentVersion: versionLabel }
    return { instance: await getVersionInstance(controlPlane, appId, versionLabel, log) }
  }
}

module.exports = { createVersionSelector }
