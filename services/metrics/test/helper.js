'use strict'

const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const platformaticService = require('@platformatic/service')
const fastify = require('fastify')
const formBody = require('@fastify/formbody')

const defaultEnv = {
  PLT_METRICS_PROMETHEUS_URL: 'http://localhost:4005',
  PLT_MACHINIST_PROVIDER: 'k8s'
}

function setUpEnvironment (env = {}) {
  Object.assign(process.env, defaultEnv, env)
}

async function startMetrics (t, controlPlane, env) {
  setUpEnvironment(env)
  const config = JSON.parse(await readFile(join(__dirname, '..', 'platformatic.json'), 'utf8'))
  config.server ||= {}
  config.server.logger ||= {}
  config.server.logger.level = 'error'
  config.watch = false
  const capability = await platformaticService.create(join(__dirname, '..'), config)
  await capability.init()
  const server = capability.getApplication()
  // We inject here the mocked "clients" for other runtime's services
  server.addHook('preHandler', (req, _reply, done) => {
    req.controlPlane = controlPlane
    done()
  })
  t.after(() => capability.stop())
  await capability.start()
  return server
}

// `select` is how the version is expected to be picked out of the metric, which
// is provider-specific: 'workload' is the Kubernetes kube_pod_labels join,
// 'label' the watt-extra deploymentVersion filter. The stub answers only the
// matching shape, so a query built for the wrong provider returns empty here
// exactly as it would against a real Prometheus.
async function startPrometheusVersionRPS (t, applicationId, versionLabel, rpsValue, urlPrefix = '/', select = 'label') {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  prometheus.register(async (prometheus) => {
    prometheus.post('/api/v1/query', async (req) => {
      const { query } = req.body
      const sanitized = sanitizePromQuery(query)

      const selected = select === 'workload'
        ? sanitized.includes(`label_app_kubernetes_io_instance="${versionLabel}"`)
        : sanitized.includes(`deploymentVersion="${versionLabel}"`)

      const appMatches = applicationId
        ? sanitized.includes(`applicationId="${applicationId}"`)
        : !sanitized.includes('applicationId=')

      if (appMatches && selected) {
        return {
          status: 'success',
          data: {
            resultType: 'vector',
            result: [{
              metric: {},
              value: [1721122686.143, rpsValue]
            }]
          }
        }
      }

      return {
        status: 'success',
        data: { resultType: 'vector', result: [] }
      }
    })
  }, { prefix: urlPrefix })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

async function startPrometheusK8s (t, applicationId, urlPrefix = '/') {
  const coresQuery = 'kube_node_status_allocatable{resource="cpu",unit="core"}'
  const cpuAllQuery = sanitizePromQuery(`
    sum(
      delta(container_cpu_usage_seconds_total{container!=""}[1m])
      * on(pod) group_left()
      kube_pod_labels{label_platformatic_dev_monitor="prometheus"}
    )`)
  const memAllQuery = sanitizePromQuery(`
    sum(
      container_memory_working_set_bytes{container!=""}
      * on(pod) group_left()
      kube_pod_labels{label_platformatic_dev_monitor="prometheus"}
    )`)

  const totalMemQuery = 'sum(kube_node_status_allocatable{resource="memory",unit="byte"})'
  const cpuAppQuery = sanitizePromQuery(`
    sum(rate(container_cpu_usage_seconds_total{pod=~".*", container!="POD"}[1m])) by (pod) 
    * on(pod) group_left() 
    kube_pod_labels{
      label_platformatic_dev_application_id="${applicationId}",
      label_platformatic_dev_monitor="prometheus"
    }
    /
    (
      sum(kube_pod_container_resource_limits{resource="cpu", unit="core"}) by (pod)
      or 
      sum(kube_pod_container_resource_requests{resource="cpu", unit="core"}) by (pod)
    )
    * on(pod) group_left()
    kube_pod_labels{
      label_platformatic_dev_application_id="${applicationId}",
      label_platformatic_dev_monitor="prometheus"
    }
    * 100`)
  const cpuAllAppsButAppQuery = sanitizePromQuery(`
    sum(rate(container_cpu_usage_seconds_total{pod=~".*", container!="POD"}[1m])) by (pod) 
    * on(pod) group_left() 
    kube_pod_labels{
      label_platformatic_dev_application_id!="${applicationId}",
      label_platformatic_dev_monitor="prometheus"
    }
    /
    (
      sum(kube_pod_container_resource_limits{resource="cpu", unit="core"}) by (pod)
      or 
      sum(kube_pod_container_resource_requests{resource="cpu", unit="core"}) by (pod)
    )
    * on(pod) group_left()
    kube_pod_labels{
      label_platformatic_dev_application_id!="${applicationId}",
      label_platformatic_dev_monitor="prometheus"
    }
    * 100`)

  const sumMemAppQuery = sanitizePromQuery(`
    sum(
      container_memory_working_set_bytes{container!=""}
      * on(pod) group_left()
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    )`)

  const avgMemAppQuery = sanitizePromQuery(`
    avg(
      container_memory_working_set_bytes{container!=""}
      * on(pod) group_left()
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    )`)

  const memAllButAppQuery = sanitizePromQuery(`
    sum(
      container_memory_working_set_bytes{container!=""}
      * on(pod) group_left()
      kube_pod_labels{
        label_platformatic_dev_application_id!="${applicationId}",
        label_platformatic_dev_monitor="prometheus"
      }
    )`)

  const cpuAllAppsQuery = sanitizePromQuery(`
    sum(rate(container_cpu_usage_seconds_total{pod=~".*", container!="POD"}[1m])) by (pod) 
    * on(pod) group_left() 
    kube_pod_labels{
      label_platformatic_dev_monitor="prometheus"
    }
    /
    (
      sum(kube_pod_container_resource_limits{resource="cpu", unit="core"}) by (pod)
      or 
      sum(kube_pod_container_resource_requests{resource="cpu", unit="core"}) by (pod)
    )
    * on(pod) group_left()
    kube_pod_labels{
      label_platformatic_dev_monitor="prometheus"
    }
    * 100`)
  const podsAppQuery = `count(kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"})`
  const podsAllQuery = 'count(kube_pod_labels{label_platformatic_dev_monitor="prometheus"})'

  const requestLatencyQuery = sanitizePromQuery(`
    avg(
    (
      rate(http_request_all_duration_seconds_sum[1m])
      * on(pod) group_left(label_platformatic_dev_application_id)
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    ) / (
      rate(http_request_all_duration_seconds_count[1m])
      * on(pod) group_left(label_platformatic_dev_application_id)
      kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"}
    ) > 0
  )`)

  const requestPerSecondQuery = sanitizePromQuery(`avg(
    (sum_over_time(http_request_all_summary_seconds_count{callerTelemetryId=""}[5m]) / 300)
    * on(pod) group_left(label_platformatic_dev_application_id)
    kube_pod_labels{label_platformatic_dev_application_id="${applicationId}"} > 0
  )`)

  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  prometheus.register(async (prometheus, opts) => {
    prometheus.post('/api/v1/query', async (req, reply) => {
      let { query } = req.body
      query = sanitizePromQuery(query)
      let value = 0
      if (query.includes(coresQuery)) {
        value = 10
      } else if (query.includes(cpuAllQuery)) {
        value = 3.14159
      } else if (query === memAllQuery) {
        value = 1721122686
      } else if (query === totalMemQuery) {
        value = 2721122686
      } else if (query === cpuAppQuery) {
        value = 40
      } else if (query === cpuAllAppsQuery) {
        value = 50
      } else if (query === cpuAllAppsButAppQuery) {
        value = 10
      } else if (query === avgMemAppQuery) {
        value = 1721122686
      } else if (query === sumMemAppQuery) {
        value = 3721122686
      } else if (query === memAllButAppQuery) {
        value = 3721122686
      } else if (query === podsAppQuery) {
        value = 3
      } else if (query === podsAllQuery) {
        value = 5
      } else if (query === requestLatencyQuery) {
        value = 0.120
      } else if (query === requestPerSecondQuery) {
        value = 50.11
      }

      return {
        status: 'success',
        data: {
          resultType: 'vector',
          result: [
            {
              metric: {},
              value: [
                1721122686.143,
                value
              ]
            }
          ]
        }
      }
    })
  }, { prefix: urlPrefix })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

async function startPrometheus (t, machineId) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  prometheus.post('/api/v1/query', async (req, reply) => {
    const { query } = req.body

    let value = 0
    if (query.includes('process_resident_memory_bytes')) {
      value = 3721122686
    } else if (query.includes('nodejs_heap_size_total_bytes')) {
      value = 2721122686
    } else if (query.includes('nodejs_heap_size_used_bytes')) {
      value = 1721122686
    } else if (query.includes('container_cpu_usage_seconds_total')) {
      value = 0.5
    } else if (query.includes('nodejs_eventloop_utilization')) {
      value = 0.461803
    } else if (query.includes('http_request_all_duration_seconds_sum')) {
      if (query.includes('1y')) {
        value = 0.123
      } else {
        value = 0.321
      }
    } else if (query.includes('histogram_quantile')) {
      if (query.includes('0.5')) {
        value = 0.222
      } else if (query.includes('0.95')) {
        value = 0.333
      } else if (query.includes('0.99')) {
        value = 0.444
      } else if (query.includes('0.9')) {
        value = 0.222
      } else {
        value = 0
      }
    } else if (query.includes('http_request_all_duration_seconds_count')) {
      if (query.includes('1y')) {
        value = 555
      } else {
        value = 666
      }
    } else if (query.includes('kube_pod_container_resource_limits{resource="memory"')) {
      value = 4721122686
    } else if (query.includes('kube_pod_container_resource_limits{resource="cpu"')) {
      value = 2
    } else if (query.includes('process_cpu_percent_usage')) {
      value = 25
    }

    return {
      status: 'success',
      data: {
        resultType: 'vector',
        result: [
          {
            metric: {
              applicationId: 'test-application-id',
              serviceId: 'test-service-id',
              telemetry_id: 'X'
            },
            value: [
              1721122686.143,
              value
            ]
          }
        ]
      }
    }
  })

  prometheus.post('/api/v1/query_range', async (req, reply) => {
    const { query } = req.body

    let value = 0
    if (query.includes('process_resident_memory_bytes')) {
      value = 2721122686
    } else if (query.includes('nodejs_heap_size_total_bytes')) {
      value = 1721122686
    } else if (query.includes('nodejs_heap_size_used_bytes')) {
      value = 3721122686
    } else if (query.includes('container_cpu_usage_seconds_total')) {
      value = 2.71828
    } else if (query.includes('process_cpu_percent_usage')) {
      value = 2.71828
    } else if (query.includes('thread_cpu_percent_usage')) {
      value = 3.71828
    } else if (query.includes('nodejs_eventloop_utilization')) {
      value = 0.461803
    } else if (query.includes('http_request_all_summary_seconds')) {
      if (query.includes('0.95')) {
        value = 0.333
      } else if (query.includes('0.99')) {
        value = 0.444
      } else if (query.includes('0.9')) {
        value = 0.222
      } else {
        value = 0
      }
    }

    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          {
            metric: {},
            values: [[
              1721122686.143,
              value
            ], [
              1721123686.143,
              value
            ], [
              1721124686.143,
              value
            ]]
          }
        ]
      }
    }
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

async function startPrometheusWithNoValues (t, machineId) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  prometheus.post('/api/v1/query', async (req, reply) => {
    const value = undefined

    return {
      status: 'success',
      data: {
        resultType: 'vector',
        result: [
          {
            metric: {
              applicationId: 'test-application-id',
              serviceId: 'test-service-id',
              telemetry_id: 'X'
            },
            value: [
              1721122686.143,
              value
            ]
          }
        ]
      }
    }
  })

  prometheus.post('/api/v1/query_range', async (req, reply) => {
    const value = undefined

    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          {
            metric: {},
            values: [[
              1721122686.143,
              value
            ], [
              1721123686.143,
              value
            ], [
              1721124686.143,
              value
            ]]
          }
        ]
      }
    }
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

const getControlPlane = (machineId) => {
  return {
    getGenerations: async () => {
      return [
        {
          id: 'generation-1'
        }
      ]
    },
    getDeployments: async () => {
      return [
        {
          machineId,
          // A deployment whose task has reported: the entrypoint lookup skips
          // deployments without an application state (pending-apply versions)
          applicationStateId: 'test-application-state-id'
        }
      ]
    },
    getApplicationStateById: async () => {
      return {
        state: {
          services: [
            {
              id: 'service-1',
              entrypoint: true
            }
          ]
        }
      }
    }
  }
}

async function startPrometheusCache (t, applicationId) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  const missQuery = `sum(http_cache_miss_count{applicationId="${applicationId}"})`
  const hitQuery = `sum(http_cache_hit_count{applicationId="${applicationId}"})`
  const missQueryAll = 'sum(http_cache_miss_count)'
  const hitQueryAll = 'sum(http_cache_hit_count)'

  prometheus.post('/api/v1/query_range', async (req, reply) => {
    let value
    const { query } = req.body

    if (query.includes(missQuery)) {
      value = 2
    } else if (query.includes(hitQuery)) {
      value = 10
    } else if (query.includes(missQueryAll)) {
      value = 20
    } else if (query.includes(hitQueryAll)) {
      value = 100
    }

    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          {
            metric: {},
            values: [[
              1721122686.143,
              value
            ]]
          }
        ]
      }
    }
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

async function startPrometheusJobs (t, applicationId) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  const messagesSentQuery = `icc_jobs_messages_sent{applicationId="${applicationId}"}`
  const messagesFailedQuery = `icc_jobs_messages_failed{applicationId="${applicationId}"}`
  const messagesRetriesQuery = `icc_jobs_messages_retries{applicationId="${applicationId}"}`
  const averageExecutionTimeQuery = `icc_jobs_messages_execution_time_sum{applicationId="${applicationId}"} / icc_jobs_messages_sent{applicationId="${applicationId}"}`

  prometheus.post('/api/v1/query', async (req, _reply) => {
    let value
    const { query } = req.body

    if (query.includes(averageExecutionTimeQuery)) {
      value = 2.5
    } else if (query.includes(messagesFailedQuery)) {
      value = 10
    } else if (query.includes(messagesRetriesQuery)) {
      value = 5
    } else if (query.includes(messagesSentQuery)) {
      value = 100
    }

    return {
      status: 'success',
      data: {
        resultType: 'vector',
        result: [
          {
            metric: {
              applicationId: `${applicationId}`
            },
            value: [
              1721122686.143,
              value
            ]
          }
        ]
      }
    }
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

async function startPrometheusJob (t, jobId) {
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  t.after(() => prometheus.close())

  const messagesSentQuery = `icc_jobs_messages_sent{jobId="${jobId}"}`
  const messagesFailedQuery = `icc_jobs_messages_failed{jobId="${jobId}"}`
  const messagesRetriesQuery = `icc_jobs_messages_retries{jobId="${jobId}"}`
  const averageExecutionTimeQuery = `icc_jobs_messages_execution_time_sum{jobId="${jobId}"} / icc_jobs_messages_sent{jobId="${jobId}"}`

  prometheus.post('/api/v1/query', async (req, _reply) => {
    let value
    const { query } = req.body

    if (query.includes(averageExecutionTimeQuery)) {
      value = 5.5
    } else if (query.includes(messagesFailedQuery)) {
      value = 20
    } else if (query.includes(messagesRetriesQuery)) {
      value = 10
    } else if (query.includes(messagesSentQuery)) {
      value = 200
    }

    return {
      status: 'success',
      data: {
        resultType: 'vector',
        result: [
          {
            metric: {},
            value: [
              1721122686.143,
              value
            ]
          }
        ]
      }
    }
  })

  await prometheus.listen({ port: 4005 })
  return prometheus
}

// Removes all spaces and new lines
function sanitizePromQuery (query) {
  return query.replace(/\s/g, '').replace(/\n/g, '')
}

module.exports = {
  startMetrics,
  startPrometheusK8s,
  startPrometheusVersionRPS,
  startPrometheus,
  startPrometheusWithNoValues,
  getControlPlane,
  startPrometheusCache,
  startPrometheusJobs,
  startPrometheusJob,
  defaultEnv
}
