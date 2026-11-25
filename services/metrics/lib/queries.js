'use strict'

const escapeLabelValue = (value) => String(value)
  .replace(/\\/g, '\\\\')
  .replace(/\n/g, '\\n')
  .replace(/"/g, '\\"')

// Join label expressions into a `{...}` selector body, dropping absent ones.
//
// Every optional label goes through this rather than being concatenated with a
// fixed comma. A hardcoded `${getAppFilter(...)}, callerTelemetryId=""` renders
// as `{, callerTelemetryId=""}` as soon as the optional part is empty, which
// PromQL rejects -- and queryPrometheus ignores the HTTP status, so Prometheus's
// error body becomes an empty result, which every reader here reads as 0. A
// malformed query is therefore silent, and reads as no traffic.
const labelSelector = (...labels) => labels.filter(Boolean).join(', ')

// How a version is selected differs by provider, and neither mechanism exists on
// the other.
//
// Kubernetes: a version is a distinct workload, so its instances are picked by
// joining `kube_pod_labels` on `app.kubernetes.io/instance` (see
// withInstanceFilter). The metric being read is still the Node.js one -- the
// join only decides which instances count, it does not substitute pod metrics
// for process metrics.
//
// Elsewhere there is no such join, and the application reports its own version
// as a `deploymentVersion` label (watt-extra 1.16.0 and later).
//
// Callers pass one or the other, never both: an application on an older
// watt-extra emits no version label at all, and requiring one would return an
// empty result rather than falling back.
const getAppFilter = (appId, deploymentVersion) => labelSelector(
  appId ? `applicationId="${escapeLabelValue(appId)}"` : '',
  deploymentVersion ? `deploymentVersion="${escapeLabelValue(deploymentVersion)}"` : ''
)

// Filter a metric to one version's pods. A version is a distinct workload
// (Deployment/Service) whose pods carry `app.kubernetes.io/instance=<workload>`
// (the version registry's controllerName). We join on that label, NOT on
// `plt.dev/version`: the latter is not exposed by kube-state-metrics and is
// absent entirely on image-derived (no explicit --version) deploys, so joining
// on it silently returns empty. `instance` is the workload/controller name.
const withInstanceFilter = (metricExpr, instance) => {
  if (!instance) return metricExpr
  return `(${metricExpr} * on(instanceId) group_left() label_replace(kube_pod_labels{label_app_kubernetes_io_instance="${instance}"}, "instanceId", "$1", "pod", "(.*)"))`
}

// Averate resident memory usage across all pods
// TEMPORARY: we should sum up the RSS of all the services by `instanceId` but currently every service return the same global RSS value.
// So we use the `max` to get the value for the whole pod, and then the average across all pods.
// Ref https://github.com/platformatic/platformatic/issues/3332
const createRSSMemoryQuery = ({ appId, instance, deploymentVersion }) =>
  `avg(max by (instanceId) (${withInstanceFilter(`process_resident_memory_bytes{${getAppFilter(appId, deploymentVersion)}}`, instance)}))`

const createTotalHEAPMemoryQuery = ({ appId, instance, deploymentVersion }) =>
  `avg(sum by (instanceId) (${withInstanceFilter(`nodejs_heap_size_total_bytes{${getAppFilter(appId, deploymentVersion)}}`, instance)}))`

const createUsedHEAPMemoryQuery = ({ appId, instance, deploymentVersion }) =>
  `avg(sum by (instanceId) (${withInstanceFilter(`nodejs_heap_size_used_bytes{${getAppFilter(appId, deploymentVersion)}}`, instance)}))`

// Whole-application CPU as a percentage of the pod's CPU limit (falling back to
// the CPU request when no limit is set), averaged across the application's pods.
//
// We must NOT use process_cpu_percent_usage here: it is computed from os.cpus()
// and is therefore node-wide (identical for every pod on the node), so it cannot
// represent a single application. The container cgroup CPU covers the whole Watt
// process (all worker threads, GC, libuv) and, divided by the pod's allocation,
// gives the app's CPU as a percentage of its limit.
const createCPUQuery = ({ appId, instance }) => {
  const vf = instance ? `, label_app_kubernetes_io_instance="${instance}"` : ''
  const podLabels = `kube_pod_labels{label_platformatic_dev_application_id="${appId}", label_platformatic_dev_monitor="prometheus"${vf}}`
  return `avg(
    sum(rate(container_cpu_usage_seconds_total{container!="POD"}[1m])) by (pod)
    * on(pod) group_left() ${podLabels}
    /
    (
      sum(kube_pod_container_resource_limits{resource="cpu", unit="core"}) by (pod)
      or
      sum(kube_pod_container_resource_requests{resource="cpu", unit="core"}) by (pod)
    )
    * on(pod) group_left() ${podLabels}
    * 100
  )`
}

const createEventLoopQuery = ({ appId, instance, deploymentVersion }) =>
  `avg(max by(instanceId) (${withInstanceFilter(`nodejs_eventloop_utilization{${getAppFilter(appId, deploymentVersion)}}`, instance)}))`

// Selects the series of any of the services
const getServicesFilter = (serviceIds) => {
  const escapedServiceIds = serviceIds.map(serviceId => serviceId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return `serviceId=~"${escapeLabelValue(escapedServiceIds.join('|'))}"`
}

// quantile as fraction, so 0.95 for 95th percentile. The latency of the slowest entrypoint.
const createLatencyQuery = ({ appId, quantile, entrypoints, instance, deploymentVersion }) => {
  const selector = labelSelector(
    getAppFilter(appId, deploymentVersion),
    getServicesFilter(entrypoints),
    `quantile="${quantile}"`
  )
  const latency = withInstanceFilter(`http_request_all_summary_seconds{${selector}}`, instance)
  return `max(avg by(serviceId)(avg by(serviceId, instanceId)(${latency})))`
}

// We should have one value for the whole process. Given that we get one value per service, uses the `max`.
const createRSSMemoryPodQuery = ({ podId, timeWindow }) =>
  `max(avg_over_time(process_resident_memory_bytes{instanceId="${podId}"}[${timeWindow}]))`

const createTotalHEAPMemoryPodQuery = ({ podId, timeWindow }) =>
  `sum(avg_over_time(nodejs_heap_size_total_bytes{instanceId="${podId}"}[${timeWindow}]))`

const createUsedHEAPMemoryPodQuery = ({ podId, timeWindow }) =>
  `sum(avg_over_time(nodejs_heap_size_used_bytes{instanceId="${podId}"}[${timeWindow}]))`

const createMemoryLimitPodQuery = (podId) =>
  `kube_pod_container_resource_limits{resource="memory", pod="${podId}"}`

// Whole-pod CPU as a percentage of the pod's CPU limit (see createCPUQuery for
// why process_cpu_percent_usage cannot be used: it is node-wide).
const createCPUPodQuery = ({ podId }) =>
  `sum(rate(container_cpu_usage_seconds_total{pod="${podId}", container!="POD"}[1m]))
    / (
      sum(kube_pod_container_resource_limits{resource="cpu", unit="core", pod="${podId}"})
      or
      sum(kube_pod_container_resource_requests{resource="cpu", unit="core", pod="${podId}"})
    )
    * 100`

// number of cores
const createAllocatedCPUPodQuery = ({ podId }) =>
  `kube_pod_container_resource_limits{resource="cpu", pod="${podId}"}`

const createEventLoopPodQuery = ({ podId }) =>
  `max(nodejs_eventloop_utilization{instanceId="${podId}"})`

// NOTE: the >0 check ensures that only routes in the timeWindow are included in the average,
// otherwise this will return NaN because all requests in the data are included, even if not hit

const createRequestLatencyQuery = ({ applicationId, timeWindow }) =>
  `avg(
    (
      rate(http_request_all_duration_seconds_sum[${timeWindow}])
      * on(pod) group_left(label_platformatic_dev_application_id)
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    ) / (
      rate(http_request_all_duration_seconds_count[${timeWindow}])
      * on(pod) group_left(label_platformatic_dev_application_id)
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    ) > 0
  )`

// Convert a Prometheus range duration (as produced by the draining checker,
// e.g. "30s", "5m", "1h") into seconds. Defaults to 1 on an unexpected format
// so the query degrades to a request count rather than throwing.
const promWindowToSeconds = (timeWindow) => {
  const match = /^(\d+)([smh])$/.exec(String(timeWindow))
  if (!match) return 1
  const value = Number(match[1])
  if (match[2] === 'h') return value * 3600
  if (match[2] === 'm') return value * 60
  return value
}

// http_request_all_summary_seconds_count resets on every scrape (see the note on
// createVersionRPSQuery below), so rate() returns ~0 under steady traffic. Use
// sum_over_time over the window divided by the window length to get per-pod RPS,
// then average across the pods that actually served traffic (the > 0 filter).
const createRequestPerSecondQuery = ({ applicationId, timeWindow }) =>
  `avg(
    (sum_over_time(http_request_all_summary_seconds_count{callerTelemetryId=""}[${timeWindow}]) / ${promWindowToSeconds(timeWindow)})
    * on(pod) group_left(label_platformatic_dev_application_id)
    kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"} > 0
  )`

// Request per second for a specific app version, filtered by labels Watt-Extra
// applies directly to the application's metrics.
// Used by the draining lifecycle checker to detect whether a draining version
// still has traffic, and by the version manager's traffic-split view. A value of
// 0 over the window means no traffic.
//
// `callerTelemetryId=""` keeps only ingress requests. A Watt app is a mesh of
// internal services (composer -> next -> fastify -> node, ...); one external
// request fans out across them and each hop increments the summary, tagged with
// the caller's telemetry id. Without this filter the rate is inflated by the
// internal fan-out (~1.4x for a 4-service app, more for deeper meshes). The
// entrypoint's external requests carry no callerTelemetryId, so the empty match
// isolates ingress from internal mesh calls. Health probes on the application
// port look like ingress too; managed workloads keep readiness and liveness on
// the dedicated metrics port so those probes never enter this metric.
//
// NOTE: http_request_all_summary_seconds_count is a prom-client summary whose
// observation window is reset on every scrape (`collect: () => this.reset()`),
// so its _count is a per-scrape delta, NOT a monotonic counter. rate() assumes a
// cumulative counter and therefore returns ~0 on this metric even under steady
// traffic, which would expire a draining version that is still being hit.
// sum_over_time() adds the per-scrape counts across the window (each request is
// counted in exactly one scrape sample, so there is no double counting), giving
// the total requests in the window; dividing by the window length yields the
// average requests per second.
//
// A version is selected the same way as every other per-version query here:
// `instance` on Kubernetes (the workload join, which needs nothing from the
// application) and `versionLabel` elsewhere (the watt-extra `deploymentVersion`
// label, 1.16.0 and later). Never both.
//
// Getting this wrong is destructive rather than merely blank. An application on
// an older watt-extra emits no `deploymentVersion`, so filtering on it returns
// no series at all, which this reader turns into 0 rps -- indistinguishable from
// genuine idleness. Two such reads expire a draining version while it is still
// serving pinned requests, which is the failure skew protection exists to
// prevent.
const createVersionRPSQuery = ({ applicationId, deploymentVersion, instance, timeWindow }) =>
  `sum(
    ${withInstanceFilter(`sum_over_time(http_request_all_summary_seconds_count{${labelSelector(getAppFilter(applicationId, deploymentVersion), 'callerTelemetryId=""')}}[${timeWindow}])`, instance)}
  ) / ${promWindowToSeconds(timeWindow)}`

module.exports = {
  createRSSMemoryQuery,
  createTotalHEAPMemoryQuery,
  createUsedHEAPMemoryQuery,
  createCPUQuery,
  createEventLoopQuery,
  createLatencyQuery,
  getServicesFilter,
  createRSSMemoryPodQuery,
  createTotalHEAPMemoryPodQuery,
  createUsedHEAPMemoryPodQuery,
  createMemoryLimitPodQuery,
  createCPUPodQuery,
  createAllocatedCPUPodQuery,
  createEventLoopPodQuery,
  createRequestPerSecondQuery,
  createRequestLatencyQuery,
  createVersionRPSQuery
}
