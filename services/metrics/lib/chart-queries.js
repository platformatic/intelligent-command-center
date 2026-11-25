'use strict'

const { getServicesFilter } = require('./queries')

const serviceIdFilter = (serviceId) => serviceId ? `, serviceId="${serviceId}"` : ''

// Services running as separate OS processes have their own labeled RSS series;
// worker-thread services do not (runtime-wide unlabeled series only, see
// platformatic#3332). max() on both branches makes their label sets equal ({})
// so `or` returns exactly one series.
const createRSSMemoryPodChartQuery = (podId, serviceId = null) => {
  const podWide = `max(process_resident_memory_bytes{instanceId="${podId}"})`
  if (!serviceId) return podWide

  const perService =
    `max(process_resident_memory_bytes{instanceId="${podId}"${serviceIdFilter(serviceId)}})`
  return `${perService} or ${podWide}`
}

const createTotalHEAPMemoryPodChartQuery = (podId, serviceId = null) => {
  if (!serviceId) {
    return `sum(nodejs_heap_size_total_bytes{instanceId="${podId}"})`
  }
  return `nodejs_heap_size_total_bytes{instanceId="${podId}"${serviceIdFilter(serviceId)}}`
}

const createOldHeapSpacePodChartQuery = (podId, serviceId = null) => {
  if (!serviceId) {
    return `sum(nodejs_heap_space_size_total_bytes{instanceId="${podId}", space="old"})`
  }
  return `nodejs_heap_space_size_total_bytes{instanceId="${podId}", space="old"${serviceIdFilter(serviceId)}}`
}

const createNewHeapSpacePodChartQuery = (podId, serviceId = null) => {
  if (!serviceId) {
    return `sum(nodejs_heap_space_size_total_bytes{instanceId="${podId}", space="new"})`
  }
  return `nodejs_heap_space_size_total_bytes{instanceId="${podId}", space="new"${serviceIdFilter(serviceId)}}`
}

const createUsedHEAPMemoryPodChartQuery = (podId, serviceId = null) => {
  if (!serviceId) {
    return `sum(nodejs_heap_size_used_bytes{instanceId="${podId}"})`
  }
  return `nodejs_heap_size_used_bytes{instanceId="${podId}"${serviceIdFilter(serviceId)}}`
}

const createCPUPodChartQuery = (podId, serviceId = null) => {
  // Whole pod: container cgroup CPU as a percentage of the pod's CPU limit
  // (process_cpu_percent_usage is node-wide). Single service: per-thread CPU.
  if (!serviceId) {
    return `sum(rate(container_cpu_usage_seconds_total{pod="${podId}", container!="POD"}[1m]))
      / (
        sum(kube_pod_container_resource_limits{resource="cpu", unit="core", pod="${podId}"})
        or
        sum(kube_pod_container_resource_requests{resource="cpu", unit="core", pod="${podId}"})
      )
      * 100`
  }
  return `thread_cpu_percent_usage{instanceId="${podId}"${serviceIdFilter(serviceId)}}`
}

// We need the `max` because we have different ELU per service in the same pod. We cannot average (if we have 10 services, one can be 99% and the other 0%) and we cannot sum up.
// So we take the max, which is also coherent with teh pod detail (where we also take the max).
const createEventLoopPodChartQuery = (podId, serviceId = null) =>
  `max(nodejs_eventloop_utilization{instanceId="${podId}"${serviceIdFilter(serviceId)}}) * 100`

// quantile as fraction, so 0.95 for 95th percentile
// The latency of the slowest service: the workers of each service are averaged
const createLatencyPodChartQuery = (podId, serviceIds, quantile) => {
  const servicesFilter = getServicesFilter(serviceIds)
  return `max(avg by(serviceId)(http_request_all_summary_seconds{instanceId="${podId}", ${servicesFilter}, quantile="${quantile}"}))`
}

module.exports = {
  createRSSMemoryPodChartQuery,
  createTotalHEAPMemoryPodChartQuery,
  createUsedHEAPMemoryPodChartQuery,
  createCPUPodChartQuery,
  createEventLoopPodChartQuery,
  createLatencyPodChartQuery,
  createOldHeapSpacePodChartQuery,
  createNewHeapSpacePodChartQuery
}
