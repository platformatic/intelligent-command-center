import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeDataState, describeObjectsPage, drainingPods, formatBytes, formatCount, formatPercent, formatRate, formatRelativeTime, formatSeconds, hasDurableObjects, membersByPod, mergeNamespaces, pagesOf, podState, shortId, summarizeDrain, sumOfPods, toSeries } from './utils.js'

test('hasDurableObjects looks for a Lavoratore application', () => {
  assert.equal(hasDurableObjects([{ type: '@platformatic/service' }, { type: '@platformatic/lavoratore' }]), true)
  assert.equal(hasDurableObjects([{ type: 'lavoratore' }]), true)
  assert.equal(hasDurableObjects([{ type: '@platformatic/next' }]), false)
  assert.equal(hasDurableObjects(undefined), false)
})

test('formats', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(null), '-')
  assert.equal(formatRate(0), '0')
  assert.equal(formatRate(4.123), '4.12')
  assert.equal(formatRate(123.4), '123')
  assert.equal(formatPercent(0), '0%')
  assert.equal(formatPercent(0.012), '1.2%')
  assert.equal(formatSeconds(0.0042), '4.2 ms')
  assert.equal(formatSeconds(0.25), '250 ms')
  assert.equal(formatSeconds(2.5), '2.5 s')
  assert.equal(formatRelativeTime('2026-01-01T00:00:00Z', Date.parse('2026-01-01T00:02:10Z')), '2m ago')
})

test('summarizeDrain adds up the answers of the pods', () => {
  const summary = summarizeDrain({
    status: 'draining',
    drainStatus: {
      status: 'blocked',
      checkedAt: '2026-01-01T00:00:00Z',
      pods: {
        b: { status: 'blocked', applications: { objects: { moved: 2, remaining: 3, blocked: 3, failed: 0, namespaces: ['Room'] } } },
        a: { status: 'drained', applications: { objects: { moved: 5, remaining: 0, blocked: 0, failed: 0, namespaces: [] } } }
      }
    }
  })

  assert.equal(summary.status, 'blocked')
  assert.equal(summary.moved, 7)
  assert.equal(summary.remaining, 3)
  assert.equal(summary.blocked, 3)
  assert.deepEqual(summary.namespaces, ['Room'])
  assert.deepEqual(summary.pods.map(pod => pod.id), ['a', 'b'])
})

test('summarizeDrain reports a version which is overdue or still waiting', () => {
  assert.equal(summarizeDrain({ status: 'draining', overdueAt: '2026-01-01T00:00:00Z', drainStatus: { status: 'blocked', pods: {} } }).status, 'overdue')
  assert.equal(summarizeDrain({ status: 'draining', overdueAt: '2026-01-01T00:00:00Z', drainStatus: { status: 'drained', pods: {} } }).status, 'drained')
  assert.equal(summarizeDrain({ status: 'draining' }).status, 'waiting')
  assert.equal(summarizeDrain({ status: 'active' }).status, null)
})

test('toSeries shapes the points for a line chart', () => {
  const series = toSeries([{ time: 1000, p50: 0.001, p95: 0.002 }], ['p50', 'p95', 'p99'], 1000)
  assert.deepEqual(series, [{ time: new Date(1000), values: [1, 2, 0] }])
})

test('the state of a pod follows its version, and its promotion only when ICC orders the deployments', () => {
  const active = { status: 'active', pods: [] }
  assert.equal(podState(active, { id: 'pod-a', promoted: true, status: 'running' }), 'promoted')
  assert.equal(podState(active, { id: 'pod-a', promoted: false, status: 'running' }), 'not promoted')

  // Without skew protection ICC promotes nothing: the pod is not waiting for a promotion
  assert.equal(podState(active, { id: 'pod-a', promoted: false, status: 'running' }, false), 'running')
  assert.equal(podState(active, { id: 'pod-a', promoted: false, status: 'starting' }, false), 'starting')

  const draining = { status: 'draining', drainStatus: { status: 'draining', pods: { 'pod-a': { status: 'drained' } } }, pods: [] }
  assert.equal(podState(draining, { id: 'pod-a' }), 'drained')
  assert.equal(podState(draining, { id: 'pod-b' }), 'draining')
  assert.equal(podState({ status: 'staged', pods: [] }, { id: 'pod-a' }), 'staged')
})

test('a failing source is said to be missing, or old when something was read before', () => {
  assert.deepEqual(describeDataState({ metrics: {}, versions: {} }), [])

  const missing = describeDataState({ metricsError: 'Bad Gateway', versions: {} })
  assert.equal(missing.length, 1)
  assert.match(missing[0], /metrics are unavailable.*Bad Gateway/)

  const stale = describeDataState({ metrics: {}, metricsError: 'Bad Gateway', metricsUpdatedAt: 1000000, versions: {} }, 1000000 + 90000)
  assert.match(stale[0], /could not be refreshed: the numbers are from 1m ago/)

  const both = describeDataState({ metricsError: 'down', versions: {}, versionsError: 'timeout' })
  assert.equal(both.length, 2)
  assert.match(both[1], /deployments could not be refreshed.*timeout/)
  assert.match(describeDataState({ versionsError: 'timeout' })[0], /deployments are unavailable/)
})

test('the members are summed by pod, and a number which is missing is not zero', () => {
  const members = membersByPod([
    { podId: 'pod-a', application: 'objects', placed: 10, inMemory: 4, room: 6, saturation: 0.4, draining: false, promoted: true },
    { podId: 'pod-a', application: 'other', placed: 2, inMemory: 1, room: null, saturation: 0.9, draining: true, promoted: true },
    { podId: 'pod-b', application: 'objects', placed: 3, inMemory: 3, room: null, saturation: null, draining: false, promoted: false }
  ])

  assert.deepEqual(members.get('pod-a'), { placed: 12, inMemory: 5, room: 6, saturation: 0.9, draining: true, promoted: true })
  assert.deepEqual(members.get('pod-b'), { placed: 3, inMemory: 3, room: null, saturation: null, draining: false, promoted: false })
  assert.equal(membersByPod(null).size, 0)

  const version = { pods: [{ id: 'pod-a' }, { id: 'pod-b' }, { id: 'pod-c' }] }
  assert.equal(sumOfPods(version, members, 'placed'), 15)
  assert.equal(sumOfPods(version, members, 'room'), 6)
  assert.equal(sumOfPods(version, new Map(), 'placed'), null)
  assert.equal(sumOfPods(version, null, 'placed'), null)
  assert.deepEqual(drainingPods(version, members), ['pod-a'])
  assert.deepEqual(drainingPods(version, null), [])
})

test('every class is a namespace, with the numbers of the metrics when they have it', () => {
  const counter = { name: 'Counter', service: 'objects', internal: false, active: 3, hibernated: 1, storageBytes: 4096, callsPerSecond: 0.5, errorRate: 0, p95: 0.02 }
  const gone = { name: 'Old', service: 'objects', internal: false, active: 1, hibernated: 0, storageBytes: 1024, callsPerSecond: 0, errorRate: 0, p95: null }
  const classes = [
    { application: 'objects', className: 'Room', internal: false, total: 0, inMemory: 0 },
    { application: 'objects', className: 'Counter', internal: false, total: 1500, inMemory: 4 },
    { application: 'objects', className: 'lavoratore:queue', internal: true, total: null, inMemory: null }
  ]

  const merged = mergeNamespaces([counter, gone], classes)
  assert.deepEqual(merged.namespaces.map(namespace => [namespace.name, namespace.total, namespace.active]), [['Counter', 1500, 3], ['Old', null, 1], ['Room', 0, 0], ['lavoratore:queue', null, 0]])
  assert.equal(merged.totalObjects, 1500)
  assert.deepEqual(merged.namespaces[2], { name: 'Room', service: 'objects', active: 0, hibernated: 0, storageBytes: 0, callsPerSecond: 0, errorRate: 0, p95: null, internal: false, total: 0 })
  assert.equal(merged.namespaces[3].internal, true)

  // Without the classes the namespaces are those of the metrics, and their total is not known
  assert.deepEqual(mergeNamespaces([counter], null), { namespaces: [{ ...counter, total: null }], totalObjects: null })
  assert.deepEqual(mergeNamespaces(undefined, null), { namespaces: [], totalObjects: null })
})

test('a pod of the active version which moves its objects away is draining', () => {
  const version = { status: 'active' }
  assert.equal(podState(version, { promoted: true }, true, { draining: true }), 'draining')
  assert.equal(podState(version, { promoted: true }, true, { draining: false }), 'promoted')
  assert.equal(podState(version, { promoted: true }, true, null), 'promoted')
})

test('a page of objects says what it misses', () => {
  assert.deepEqual(describeObjectsPage(null), [])
  assert.deepEqual(describeObjectsPage({ status: 'ok', complete: true, truncated: false }), [])
  assert.match(describeObjectsPage({ status: 'unsupported' })[0], /keeps no index/)
  assert.match(describeObjectsPage({ status: 'unknown_class' })[0], /has this class/)
  assert.match(describeObjectsPage({ status: 'ok', complete: false })[0], /does not write the index/)
  assert.match(describeObjectsPage({ status: 'ok', truncated: true })[0], /narrow the search/)
  assert.match(describeObjectsPage({ total: 0, skipped: ['legacy'] })[0], /legacy are missing/)
})

test('pages and counts', () => {
  assert.equal(pagesOf(0, 20), 1)
  assert.equal(pagesOf(20, 20), 1)
  assert.equal(pagesOf(21, 20), 2)
  assert.equal(pagesOf(12400, 20), 620)
  assert.equal(formatCount(12400), '12,400')
  assert.equal(formatCount(null), '-')
})

test('the ID of an object is shortened', () => {
  assert.equal(shortId('a'.repeat(60) + 'bcde'), 'aaaaaaaa...bcde')
  assert.equal(shortId('abc'), 'abc')
  assert.equal(shortId(null), '-')
})
