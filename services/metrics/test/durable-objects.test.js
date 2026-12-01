'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fastify = require('fastify')
const formBody = require('@fastify/formbody')
const { startMetrics } = require('./helper')

// A Prometheus answering each query from the first matching entry of `answers`,
// a list of [text the query contains, result]. It records the queries it got.
async function startPrometheus (t, answers) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())
  const queries = []

  const answer = (query) => {
    for (const [text, result] of answers) {
      if (query.includes(text)) return result
    }
    return []
  }

  prometheus.post('/api/v1/query', async (req) => {
    queries.push(req.body.query)
    return { status: 'success', data: { resultType: 'vector', result: answer(req.body.query) } }
  })

  prometheus.post('/api/v1/query_range', async (req) => {
    queries.push(req.body.query)
    return { status: 'success', data: { resultType: 'matrix', result: answer(req.body.query) } }
  })

  await prometheus.listen({ port: 4005 })
  return queries
}

const sample = (metric, value) => ({ metric, value: [1721122686, String(value)] })

test('the overview lists the classes and the pods of an application', async (t) => {
  const appId = 'test-application-id'
  // The class is in `exported_namespace` when the scrape keeps the namespace of the target, in `namespace` otherwise
  const queries = await startPrometheus(t, [
    ['histogram_quantile', [sample({ serviceId: 'objects', exported_namespace: 'Counter', namespace: 'platformatic' }, 0.02), sample({ exported_namespace: 'Room', namespace: 'platformatic' }, 'NaN')]],
    ['sum by (instanceId) (lavoratore_do_active_instances', [sample({ instanceId: 'pod-a' }, 3), sample({ instanceId: 'pod-b' }, 2)]],
    ['sum by (instanceId) (lavoratore_do_storage_bytes', [sample({ instanceId: 'pod-a' }, 1024), sample({ instanceId: 'pod-b' }, 2048)]],
    ['sum by (instanceId) (rate(lavoratore_do_calls_total', [sample({ instanceId: 'pod-a' }, 4)]],
    ['sum by (instanceId)', []],
    ['result="error"', [sample({ serviceId: 'objects', exported_namespace: 'Counter', namespace: 'platformatic' }, 1)]],
    ['rate(lavoratore_do_calls_total', [sample({ serviceId: 'objects', exported_namespace: 'Counter', namespace: 'platformatic' }, 4)]],
    ['lavoratore_do_active_instances', [sample({ serviceId: 'objects', exported_namespace: 'Counter', namespace: 'platformatic' }, 4), sample({ serviceId: 'other', exported_namespace: 'Counter', namespace: 'platformatic' }, 2), sample({ namespace: 'Room' }, 1), sample({ exported_namespace: 'lavoratore:queue', namespace: 'platformatic' }, 0)]],
    ['lavoratore_do_hibernated_instances', [sample({ namespace: 'Room' }, 2)]],
    ['lavoratore_do_storage_bytes', [sample({ serviceId: 'objects', exported_namespace: 'Counter', namespace: 'platformatic' }, 3072)]]
  ])
  const server = await startMetrics(t)

  const res = await server.inject({ method: 'GET', url: `/apps/${appId}/durable-objects` })
  assert.equal(res.statusCode, 200)

  assert.deepEqual(res.json(), {
    namespaces: [
      { name: 'Counter', service: 'objects', internal: false, active: 4, hibernated: 0, storageBytes: 3072, callsPerSecond: 4, errorRate: 0.25, p95: 0.02 },
      // The class of another application with the same name is another namespace
      { name: 'Counter', service: 'other', internal: false, active: 2, hibernated: 0, storageBytes: 0, callsPerSecond: 0, errorRate: 0, p95: null },
      // Nobody called it: its quantile has no value
      { name: 'Room', service: null, internal: false, active: 1, hibernated: 2, storageBytes: 0, callsPerSecond: 0, errorRate: 0, p95: null },
      { name: 'lavoratore:queue', service: null, internal: true, active: 0, hibernated: 0, storageBytes: 0, callsPerSecond: 0, errorRate: 0, p95: null }
    ],
    pods: [
      { id: 'pod-a', active: 3, hibernated: 0, storageBytes: 1024, callsPerSecond: 4 },
      { id: 'pod-b', active: 2, hibernated: 0, storageBytes: 2048, callsPerSecond: 0 }
    ],
    totals: { active: 7, hibernated: 2, storageBytes: 3072, callsPerSecond: 4, errorRate: 0.25 }
  })

  for (const query of queries) {
    assert.ok(query.includes(`applicationId="${appId}"`), query)
  }
})

test('the charts return the series of one class, keyed by time', async (t) => {
  const appId = 'test-application-id'
  const queries = await startPrometheus(t, [
    ['result="error"', []],
    ['histogram_quantile(0.95, sum by (le) ((rate(lavoratore_do_call_duration_seconds_bucket', [{ metric: {}, values: [[1060, '0.5']] }]],
    ['histogram_quantile', []],
    ['rate(lavoratore_do_calls_total', [{ metric: {}, values: [[1000, '2'], [1060, '3']] }]],
    ['lavoratore_do_active_instances', [{ metric: {}, values: [[1000, '7'], [1060, '8']] }]]
  ])
  const server = await startMetrics(t)

  const res = await server.inject({ method: 'GET', url: `/apps/${appId}/durable-objects/charts?namespace=Counter&window=60` })
  assert.equal(res.statusCode, 200)

  const { namespace, window, step, points } = res.json()
  assert.equal(namespace, 'Counter')
  assert.equal(window, 60)
  assert.equal(step, 60)
  assert.equal(points.length, 2)
  assert.deepEqual({ time: points[0].time, calls: points[0].calls, active: points[0].active, p95: points[0].p95, errors: points[0].errors }, { time: 1000000, calls: 2, active: 7, p95: 0, errors: 0 })
  assert.deepEqual({ time: points[1].time, calls: points[1].calls, active: points[1].active, p95: points[1].p95 }, { time: 1060000, calls: 3, active: 8, p95: 0.5 })

  // Both labels which can hold the class are read
  const calls = queries.find(query => query.startsWith('sum((rate(lavoratore_do_calls_total') && !query.includes('result='))
  assert.ok(calls.includes('exported_namespace="Counter"'))
  assert.ok(calls.includes('exported_namespace="", namespace="Counter"'))
  assert.ok(!calls.includes('serviceId='))

  // With a service, only the class of that application
  const before = queries.length
  const scoped = await server.inject({ method: 'GET', url: `/apps/${appId}/durable-objects/charts?namespace=Counter&service=objects` })
  assert.equal(scoped.json().service, 'objects')
  for (const query of queries.slice(before)) {
    assert.ok(query.includes('serviceId="objects"'), query)
  }
})

test('the charts refuse a window which is not offered and need a namespace', async (t) => {
  const server = await startMetrics(t)

  const unknownWindow = await server.inject({ method: 'GET', url: '/apps/app-1/durable-objects/charts?namespace=Counter&window=7' })
  assert.equal(unknownWindow.statusCode, 400)

  const noNamespace = await server.inject({ method: 'GET', url: '/apps/app-1/durable-objects/charts' })
  assert.equal(noNamespace.statusCode, 400)
})

test('a class name is escaped in the queries', async (t) => {
  const queries = await startPrometheus(t, [])
  const server = await startMetrics(t)

  const res = await server.inject({ method: 'GET', url: `/apps/app-1/durable-objects/charts?namespace=${encodeURIComponent('a"b')}` })
  assert.equal(res.statusCode, 200)
  assert.ok(queries.length > 0)
  for (const query of queries) {
    assert.ok(query.includes('exported_namespace="a\\"b"'), query)
  }
})
