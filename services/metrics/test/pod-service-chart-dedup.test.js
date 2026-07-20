'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fastify = require('fastify')
const formBody = require('@fastify/formbody')
const { startMetrics } = require('./helper')

// Since platformatic/platformatic#3332 the runtime reports process-level metrics
// (process_resident_memory_bytes) as:
//   - a single runtime-wide series WITHOUT a serviceId label (worker-thread
//     services share the runtime process, so no per-service series exist), plus
//   - one series WITH a serviceId label per service running as a separate OS
//     process (started via `application.commands`), carrying that process's own
//     RSS.
// This fake Prometheus emulates that series set for the query shapes we send:
// a plain selector, max(selector), and `max(left) or max(fallback)`.
async function startDedupedPrometheus (t, { runtimeRss, processServices = {} }) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  const matrix = (value) => ({
    status: 'success',
    data: {
      resultType: 'matrix',
      result: [
        {
          metric: {},
          values: [
            [1721122686.143, value],
            [1721123686.143, value],
            [1721124686.143, value]
          ]
        }
      ]
    }
  })

  const empty = () => ({
    status: 'success',
    data: { resultType: 'matrix', result: [] }
  })

  const maxOverAllRssSeries = () => Math.max(runtimeRss, ...Object.values(processServices))

  prometheus.post('/api/v1/query_range', async (req) => {
    const { query } = req.body

    if (query.includes('process_resident_memory_bytes')) {
      const serviceId = query.match(/serviceId="([^"]+)"/)?.[1]
      if (!serviceId) return matrix(maxOverAllRssSeries())
      // A per-service series only exists for services running as separate
      // OS processes.
      if (serviceId in processServices) return matrix(processServices[serviceId])
      // No matching series: the `or` fallback (if present) selects pod-wide RSS.
      if (query.includes(' or ')) return matrix(maxOverAllRssSeries())
      return empty()
    }
    if (query.includes('nodejs_heap_size_total_bytes')) return matrix(1721122686)
    if (query.includes('nodejs_heap_size_used_bytes')) return matrix(3721122686)
    if (query.includes('nodejs_heap_space_size_total_bytes')) return matrix(721122686)
    if (query.includes('thread_cpu_percent_usage')) return matrix(3.71828)
    if (query.includes('nodejs_eventloop_utilization')) return matrix(0.461803)
    if (query.includes('http_request_all_summary_seconds')) return matrix(0.333)
    return matrix(0)
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

const RUNTIME_RSS = 2721122686
const CHILD_RSS = 521122686

test('worker-thread service chart falls back to pod-wide RSS', async (t) => {
  await startDedupedPrometheus(t, { runtimeRss: RUNTIME_RSS })
  const server = await startMetrics(t)

  const res = await server.inject({
    method: 'GET',
    url: '/apps/test-application-id/pods/pod-id/services/service-1'
  })
  assert.equal(res.statusCode, 200)

  const { chart } = res.json()
  assert.ok(chart.length > 0, 'chart data must not be empty when per-service RSS series are gone')

  for (const point of chart) {
    assert.equal(parseFloat(point.rss), RUNTIME_RSS, 'rss must fall back to the pod-wide series')
    assert.ok(parseFloat(point.cpu) > 0, `cpu must survive the missing RSS series, got ${point.cpu}`)
    assert.ok(parseFloat(point.elu) > 0, `elu must survive the missing RSS series, got ${point.elu}`)
  }
})

test('separate-process service chart shows that process own RSS', async (t) => {
  await startDedupedPrometheus(t, {
    runtimeRss: RUNTIME_RSS,
    processServices: { 'svc-child': CHILD_RSS }
  })
  const server = await startMetrics(t)

  const res = await server.inject({
    method: 'GET',
    url: '/apps/test-application-id/pods/pod-id/services/svc-child'
  })
  assert.equal(res.statusCode, 200)

  const { chart } = res.json()
  assert.ok(chart.length > 0)

  for (const point of chart) {
    assert.equal(
      parseFloat(point.rss),
      CHILD_RSS,
      'a service running as a separate OS process must show its own RSS, not the pod-wide one'
    )
  }
})
