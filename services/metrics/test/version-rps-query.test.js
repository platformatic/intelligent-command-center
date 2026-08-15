'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')

const { createVersionRPSQuery } = require('../lib/queries')
const { createVersionSelector } = require('../lib/version-selector')

const args = { applicationId: 'app-1', timeWindow: '30m' }

test('Kubernetes selects the version by workload join, not by version label', () => {
  // The regression this guards: an application on watt-extra < 1.16.0 emits no
  // `deploymentVersion` label, so a query filtering on one matches no series.
  // getVersionRPSMetrics turns an empty result into 0, the http-traffic policy
  // counts two zeros and expires the version -- while it is still serving the
  // pinned traffic it was kept alive for.
  const q = createVersionRPSQuery({ ...args, instance: 'my-app-v1' })

  assert.match(q, /kube_pod_labels\{label_app_kubernetes_io_instance="my-app-v1"\}/)
  assert.match(q, /applicationId="app-1"/)
  assert.ok(!q.includes('deploymentVersion='),
    'k8s must not require a label the application may not emit')
})

test('ECS selects the version by the watt-extra deploymentVersion label', () => {
  // No kube-state-metrics to join against, so the application reports its own
  // version (watt-extra 1.16.0 and later).
  const q = createVersionRPSQuery({ ...args, deploymentVersion: 'v1' })

  assert.match(q, /deploymentVersion="v1"/)
  assert.match(q, /applicationId="app-1"/)
  assert.ok(!q.includes('kube_pod_labels'), 'there is no such join off Kubernetes')
})

test('the query reads ingress application metrics directly', () => {
  const q = createVersionRPSQuery({ ...args, instance: 'my-app-v1' })
  assert.match(q, /http_request_all_summary_seconds_count/)
  assert.match(q, /callerTelemetryId=""/)
})

test('the query uses sum_over_time divided by the window, never rate()', () => {
  // This counter resets on every scrape, so rate() reads approximately zero
  // under steady traffic and would expire a version that is still being served.
  const q = createVersionRPSQuery({ ...args, deploymentVersion: 'v1' })
  assert.match(q, /sum_over_time\(/)
  assert.ok(!q.includes('rate('), 'rate() is wrong for a per-scrape delta')
  assert.match(q, /\/ 1800$/)
})

test('the window is converted consistently', () => {
  assert.match(createVersionRPSQuery({ ...args, timeWindow: '1h' }), /\/ 3600$/)
  assert.match(createVersionRPSQuery({ ...args, timeWindow: '90s' }), /\/ 90$/)
})

test('the selector resolves a version label per provider', async () => {
  const controlPlane = {
    getApplicationVersions: async () => ({
      versions: [{ versionLabel: 'v1', controllerName: 'my-app-v1' }]
    })
  }

  const k8s = createVersionSelector({ provider: 'k8s' })
  assert.deepStrictEqual(await k8s(controlPlane, 'app-1', 'v1'), { instance: 'my-app-v1' })

  const ecs = createVersionSelector({ provider: 'ecs' })
  assert.deepStrictEqual(await ecs(controlPlane, 'app-1', 'v1'), { deploymentVersion: 'v1' })

  // No version asked for: whole-application metrics, no selection either way.
  assert.deepStrictEqual(await k8s(controlPlane, 'app-1', null), {})
})

test('an unresolvable Kubernetes version reads the whole application, not nothing', async () => {
  // A version with no controllerName recorded yields no join. That over-reports
  // (whole app instead of one version), which keeps a draining version alive;
  // the opposite error expires it while it serves.
  const controlPlane = { getApplicationVersions: async () => ({ versions: [] }) }
  const k8s = createVersionSelector({ provider: 'k8s' })

  const selection = await k8s(controlPlane, 'app-1', 'v1')
  assert.deepStrictEqual(selection, { instance: null })

  const q = createVersionRPSQuery({ ...args, ...selection })
  assert.ok(!q.includes('kube_pod_labels'))
  assert.ok(!q.includes('deploymentVersion='))
  assert.match(q, /applicationId="app-1"/)
})

test('every optional label is joined, never concatenated with a fixed comma', () => {
  // The legacy Kubernetes endpoint may be called without applicationId, which is
  // its original contract. A hardcoded comma renders `{, callerTelemetryId=""}`,
  // which PromQL rejects -- and queryPrometheus ignores the HTTP status, so the
  // error body becomes an empty result and reads as 0 rps. A malformed query is
  // silent here, and silence means "no traffic", which expires the version.
  const q = createVersionRPSQuery({ timeWindow: '30m', instance: 'my-app-v1' })

  assert.ok(!q.includes('{,'), 'a selector must never start with a comma')
  assert.ok(!q.includes(', }'), 'nor end with a dangling one')
  assert.match(q, /http_request_all_summary_seconds_count\{callerTelemetryId=""\}/)
  assert.match(q, /kube_pod_labels\{label_app_kubernetes_io_instance="my-app-v1"\}/)
})

test('a query with no optional labels at all is still well formed', () => {
  const q = createVersionRPSQuery({ timeWindow: '30m' })
  assert.ok(!q.includes('{,'))
  assert.match(q, /http_request_all_summary_seconds_count\{callerTelemetryId=""\}/)
})
