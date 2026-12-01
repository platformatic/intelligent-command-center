'use strict'

const { queryPrometheus, queryRangePrometheus } = require('./prom')

// The metrics of the Durable Objects of Lavoratore (lavoratore_do_*), read for
// the UI. Each series carries the class of the objects in a `namespace` label,
// which collides with the namespace label of the scrape target: Prometheus
// then keeps it as `exported_namespace`, unless the scrape honors the labels
// of the target. Both are read.
//
// Two Lavoratore applications of a Watt can export a class with the same
// name: a namespace is a class of one application, the `serviceId` label.
const CLASS_LABELS = 'serviceId, exported_namespace, namespace'

const escapeLabelValue = (value) => String(value)
  .replace(/\\/g, '\\\\')
  .replace(/\n/g, '\\n')
  .replace(/"/g, '\\"')

function className (metric = {}) {
  return metric.exported_namespace || metric.namespace || null
}

// The namespaces Lavoratore keeps for itself, like the one of its queues
function isInternal (name) {
  return name.startsWith('lavoratore:')
}

function appSelector (appId) {
  return `applicationId="${escapeLabelValue(appId)}"`
}

// The key of a namespace: its application and its class
function namespaceKey (metric = {}) {
  const name = className(metric)
  return name === null ? null : JSON.stringify([metric.serviceId || null, name])
}

// The two selectors of a metric of one class, one for each label which can
// hold it; `or` joins what each matches. With a service, only the class of
// that application.
function classSelectors (metric, appId, name, extra = '', service = null) {
  const value = escapeLabelValue(name)
  const labels = `${service ? `, serviceId="${escapeLabelValue(service)}"` : ''}${extra ? `, ${extra}` : ''}`
  return [
    `${metric}{${appSelector(appId)}, exported_namespace="${value}"${labels}}`,
    `${metric}{${appSelector(appId)}, exported_namespace="", namespace="${value}"${labels}}`
  ]
}

function ofClass (metric, appId, name, service = null) {
  return `(${classSelectors(metric, appId, name, '', service).join(' or ')})`
}

function rateOfClass (metric, appId, name, range, extra = '', service = null) {
  return `(${classSelectors(metric, appId, name, extra, service).map(selector => `rate(${selector}${range})`).join(' or ')})`
}

function number (value) {
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function vector (res) {
  return res?.data?.result ?? []
}

// Reads `metric` grouped by `labels` into a map of the group to its value
function collect (res, key) {
  const values = new Map()
  for (const row of vector(res)) {
    const id = key(row.metric)
    const value = parseFloat(row.value?.[1])
    // A quantile of a class nobody called is NaN: it has no value, not zero
    if (id === null || id === undefined || !Number.isFinite(value)) continue
    values.set(id, (values.get(id) ?? 0) + value)
  }
  return values
}

const RATE_WINDOW = '2m'
const QUANTILE_WINDOW = '5m'

async function getDurableObjectsOverview (appId) {
  const app = appSelector(appId)
  const byClass = (expr) => `sum by (${CLASS_LABELS}) (${expr})`
  const byPod = (expr) => `sum by (instanceId) (${expr})`

  const queries = {
    active: byClass(`lavoratore_do_active_instances{${app}}`),
    hibernated: byClass(`lavoratore_do_hibernated_instances{${app}}`),
    storage: byClass(`lavoratore_do_storage_bytes{${app}}`),
    calls: byClass(`rate(lavoratore_do_calls_total{${app}}[${RATE_WINDOW}])`),
    errors: byClass(`rate(lavoratore_do_calls_total{${app}, result="error"}[${RATE_WINDOW}])`),
    p95: `histogram_quantile(0.95, sum by (le, ${CLASS_LABELS}) (rate(lavoratore_do_call_duration_seconds_bucket{${app}}[${QUANTILE_WINDOW}])))`,
    podActive: byPod(`lavoratore_do_active_instances{${app}}`),
    podHibernated: byPod(`lavoratore_do_hibernated_instances{${app}}`),
    podStorage: byPod(`lavoratore_do_storage_bytes{${app}}`),
    podCalls: byPod(`rate(lavoratore_do_calls_total{${app}}[${RATE_WINDOW}])`)
  }

  const names = Object.keys(queries)
  const results = await Promise.all(names.map(name => queryPrometheus(queries[name])))
  const res = {}
  for (let i = 0; i < names.length; i++) res[names[i]] = results[i]

  const active = collect(res.active, namespaceKey)
  const hibernated = collect(res.hibernated, namespaceKey)
  const storage = collect(res.storage, namespaceKey)
  const calls = collect(res.calls, namespaceKey)
  const errors = collect(res.errors, namespaceKey)
  const p95 = collect(res.p95, namespaceKey)

  const keys = new Set([...active.keys(), ...storage.keys(), ...calls.keys()])
  const namespaces = []
  const totals = { active: 0, hibernated: 0, storageBytes: 0, callsPerSecond: 0, errorRate: 0 }
  let totalErrors = 0

  for (const key of [...keys].sort()) {
    const [service, name] = JSON.parse(key)
    const callsPerSecond = calls.get(key) ?? 0
    const errorsPerSecond = errors.get(key) ?? 0

    namespaces.push({
      name,
      service,
      internal: isInternal(name),
      active: active.get(key) ?? 0,
      hibernated: hibernated.get(key) ?? 0,
      storageBytes: storage.get(key) ?? 0,
      callsPerSecond,
      errorRate: callsPerSecond > 0 ? errorsPerSecond / callsPerSecond : 0,
      p95: p95.has(key) ? p95.get(key) : null
    })

    totals.active += active.get(key) ?? 0
    totals.hibernated += hibernated.get(key) ?? 0
    totals.storageBytes += storage.get(key) ?? 0
    totals.callsPerSecond += callsPerSecond
    totalErrors += errorsPerSecond
  }

  // By class, then by application
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  namespaces.sort((a, b) => compare(a.name, b.name) || compare(a.service ?? '', b.service ?? ''))

  totals.errorRate = totals.callsPerSecond > 0 ? totalErrors / totals.callsPerSecond : 0

  const podId = (metric) => metric.instanceId ?? null
  const podActive = collect(res.podActive, podId)
  const podHibernated = collect(res.podHibernated, podId)
  const podStorage = collect(res.podStorage, podId)
  const podCalls = collect(res.podCalls, podId)
  const pods = []

  for (const id of [...new Set([...podActive.keys(), ...podStorage.keys(), ...podCalls.keys()])].sort()) {
    pods.push({
      id,
      active: podActive.get(id) ?? 0,
      hibernated: podHibernated.get(id) ?? 0,
      storageBytes: podStorage.get(id) ?? 0,
      callsPerSecond: podCalls.get(id) ?? 0
    })
  }

  return { namespaces, pods, totals }
}

// The windows the charts offer, in minutes, each with about sixty points
const WINDOWS = [15, 60, 360, 1440]

// The series of a class over a window: of one application with a service, of
// every application exporting it otherwise
async function getDurableObjectsCharts (appId, name, windowMinutes = 60, now = Date.now(), service = null) {
  if (!WINDOWS.includes(windowMinutes)) windowMinutes = 60

  const stepSeconds = windowMinutes
  const end = Math.floor(now / 1000)
  const start = end - windowMinutes * 60
  // A rate needs a few scrapes, and at least a step, not to skip samples
  const range = `[${Math.max(120, stepSeconds * 2)}s]`
  const rate = (metric, extra) => `sum(${rateOfClass(metric, appId, name, range, extra, service)})`
  const quantile = (q, metric) => `histogram_quantile(${q}, sum by (le) (${rateOfClass(metric, appId, name, range, '', service)}))`

  const queries = {
    calls: rate('lavoratore_do_calls_total'),
    errors: rate('lavoratore_do_calls_total', 'result="error"'),
    p50: quantile(0.5, 'lavoratore_do_call_duration_seconds_bucket'),
    p95: quantile(0.95, 'lavoratore_do_call_duration_seconds_bucket'),
    p99: quantile(0.99, 'lavoratore_do_call_duration_seconds_bucket'),
    active: `sum(${ofClass('lavoratore_do_active_instances', appId, name, service)})`,
    hibernated: `sum(${ofClass('lavoratore_do_hibernated_instances', appId, name, service)})`,
    storageBytes: `sum(${ofClass('lavoratore_do_storage_bytes', appId, name, service)})`,
    cpuP95: quantile(0.95, 'lavoratore_do_event_cpu_seconds_bucket'),
    replicationP95: quantile(0.95, 'lavoratore_do_replication_seconds_bucket'),
    activations: rate('lavoratore_do_activations_total'),
    evictions: rate('lavoratore_do_evictions_total')
  }

  const names = Object.keys(queries)
  const results = await Promise.all(names.map(key => queryRangePrometheus(queries[key], start, end, `${stepSeconds}s`)))

  // The series do not all have a sample at every step: a quantile has none
  // while nothing is called. The points are keyed by time, missing ones are 0.
  const byTime = new Map()

  for (let i = 0; i < names.length; i++) {
    const values = results[i]?.data?.result?.[0]?.values ?? []
    for (const [time, value] of values) {
      let point = byTime.get(time)
      if (!point) {
        point = { time: time * 1000 }
        byTime.set(time, point)
      }
      point[names[i]] = number(value)
    }
  }

  const points = []
  for (const time of [...byTime.keys()].sort((a, b) => a - b)) {
    const point = byTime.get(time)
    for (const key of names) point[key] ??= 0
    points.push(point)
  }

  return { namespace: name, service, window: windowMinutes, step: stepSeconds, points }
}

module.exports = {
  getDurableObjectsOverview,
  getDurableObjectsCharts,
  WINDOWS
}
