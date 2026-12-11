'use strict'

// A time slot bucket entry has the metrics of each live service of the application:
// `metrics = { [serviceId]: { elu, heap, rps } }`. A run processes only the services with new
// batches, so a listed service can have no value: it holds its last value. A service not listed was
// removed and no longer counts.

// The last value of each metric of every service listed in the latest entry, for the entry that
// starts the next slot: a service quiet at the start of that slot still counts with it.
function getLatestServicesMetrics (entries) {
  const lastMetrics = {}
  for (const { metrics = {} } of entries) {
    for (const [serviceId, serviceMetrics] of Object.entries(metrics)) {
      lastMetrics[serviceId] = { ...lastMetrics[serviceId], ...serviceMetrics }
    }
  }

  const latestServices = Object.keys(entries.at(-1)?.metrics ?? {})
  const latestMetrics = {}
  for (const serviceId of latestServices) latestMetrics[serviceId] = lastMetrics[serviceId]
  return latestMetrics
}

// The max across services of a metric at each entry, as samples { timestamp, value } for
// calculateTimeWeightedPercentiles. `value` is null when no listed service has a value yet.
function getMaxMetricSamples (entries, metricName) {
  const lastValues = new Map()
  const samples = []
  for (const { timestamp, metrics = {} } of entries) {
    for (const serviceId of lastValues.keys()) {
      if (!(serviceId in metrics)) lastValues.delete(serviceId)
    }
    for (const [serviceId, serviceMetrics] of Object.entries(metrics)) {
      const value = serviceMetrics[metricName]
      if (Number.isFinite(value)) lastValues.set(serviceId, value)
    }

    const value = lastValues.size > 0 ? Math.max(...lastValues.values()) : null
    samples.push({ timestamp, value })
  }
  return samples
}

module.exports = { getLatestServicesMetrics, getMaxMetricSamples }
