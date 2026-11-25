'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  createVersionRPSQuery,
  createRequestPerSecondQuery,
  createRSSMemoryQuery,
  createEventLoopQuery,
  createLatencyQuery
} = require('../lib/queries')
const { createLatencyPodChartQuery } = require('../lib/chart-queries')

test('application metrics filter directly on Watt-Extra deployment version', () => {
  const options = { appId: 'app-1', deploymentVersion: 'dpl_version' }
  const queries = [
    createRSSMemoryQuery(options),
    createEventLoopQuery(options),
    createLatencyQuery({ ...options, entrypoints: ['main'], quantile: '0.95' })
  ]

  for (const query of queries) {
    assert.ok(query.includes('applicationId="app-1", deploymentVersion="dpl_version"'))
    assert.ok(!query.includes('kube_pod_labels'))
  }
})

test('deployment version label values are escaped in PromQL selectors', () => {
  const query = createEventLoopQuery({ appId: 'app-1', deploymentVersion: 'bad"\\\nvalue' })
  assert.ok(query.includes('deploymentVersion="bad\\"\\\\\\nvalue"'))
})

// http_request_all_summary_seconds_count resets on every scrape, so it is not a
// monotonic counter and rate() returns ~0 even under steady traffic. The version
// RPS query must use sum_over_time() (total requests in the window) normalized by
// the window length, otherwise the draining checker expires live versions.
test('createVersionRPSQuery uses sum_over_time (not rate) over the window', () => {
  const q = createVersionRPSQuery({ applicationId: 'app-1', deploymentVersion: 'v1', timeWindow: '60s' })
  assert.ok(
    q.includes('sum_over_time(http_request_all_summary_seconds_count{applicationId="app-1", deploymentVersion="v1", callerTelemetryId=""}[60s])'),
    'aggregates the per-scrape ingress counts over the window'
  )
  assert.ok(!/\brate\(/.test(q), 'does not use rate() on the reset-per-scrape summary')
  assert.ok(!q.includes('kube_pod_labels'))
  assert.ok(q.trim().endsWith('/ 60'), 'normalizes by the window length in seconds')
})

// Internal service-to-service hops carry a callerTelemetryId; ingress requests
// do not. Filtering to the empty match keeps only ingress so the per-version RPS
// is not inflated by the Watt mesh fan-out.
test('createVersionRPSQuery counts ingress only (excludes internal mesh hops)', () => {
  const q = createVersionRPSQuery({ applicationId: 'app-1', deploymentVersion: 'v1', timeWindow: '60s' })
  assert.ok(q.includes('callerTelemetryId=""'), 'filters out internal service-to-service calls')
})

test('createVersionRPSQuery normalizes the window units to seconds', () => {
  const ends = (timeWindow, divisor) =>
    createVersionRPSQuery({ applicationId: 'app-1', deploymentVersion: 'a-v', timeWindow }).trim().endsWith(`/ ${divisor}`)
  assert.ok(ends('45s', 45), 'seconds')
  assert.ok(ends('2m', 120), 'minutes')
  assert.ok(ends('1h', 3600), 'hours')
})

test('createRequestPerSecondQuery uses sum_over_time normalized by the window', () => {
  const q = createRequestPerSecondQuery({ applicationId: 'app-1', timeWindow: '5m' })
  assert.ok(
    q.includes('sum_over_time(http_request_all_summary_seconds_count{callerTelemetryId=""}[5m]) / 300'),
    'per-pod ingress RPS from sum_over_time over the window divided by window seconds'
  )
  assert.ok(!/\brate\(/.test(q), 'does not use rate() on the reset-per-scrape summary')
  assert.ok(q.includes('label_platformatic_dev_application_id="app-1"'))
  assert.ok(q.includes('> 0'), 'keeps the >0 filter so idle pods do not skew the average')
})

// Version selection is provider-specific, and an application that predates
// watt-extra 1.16.0 reports no version label at all -- there was never a
// `version` label to fall back to. Kubernetes therefore keeps selecting a
// version by its workload, through kube-state-metrics, which needs nothing from
// the application. What is read is still the Node.js metric.

test('a Kubernetes version filter joins on the workload, not on an app label', () => {
  const q = createRSSMemoryQuery({ appId: 'app-1', instance: 'myapp-v1' })
  assert.ok(q.includes('process_resident_memory_bytes{applicationId="app-1"}'), 'the Node.js metric is what is read')
  assert.ok(q.includes('label_app_kubernetes_io_instance="myapp-v1"'), 'the workload selects the version')
  assert.ok(!q.includes('deploymentVersion'), 'nothing is required of the application')
})

test('elsewhere the version filter is the label the application reports', () => {
  const q = createRSSMemoryQuery({ appId: 'app-1', deploymentVersion: 'v1' })
  assert.ok(q.includes('deploymentVersion="v1"'))
  assert.ok(!q.includes('kube_pod_labels'), 'there is no such join off Kubernetes')
})

test('the latency query averages each entrypoint and takes the slowest one', () => {
  const query = createLatencyQuery({ appId: 'app-1', entrypoints: ['api', 'my.admin'], quantile: '0.95' })
  assert.equal(
    query,
    'max(avg by(serviceId)(avg by(serviceId, instanceId)(http_request_all_summary_seconds{' +
      'applicationId="app-1", serviceId=~"api|my\\\\.admin", quantile="0.95"})))'
  )
})

test('the pod latency query averages the workers of each service and takes the slowest one', () => {
  assert.equal(
    createLatencyPodChartQuery('pod-1', ['api', 'admin'], '0.5'),
    'max(avg by(serviceId)(http_request_all_summary_seconds{instanceId="pod-1", serviceId=~"api|admin", quantile="0.5"}))'
  )
})
