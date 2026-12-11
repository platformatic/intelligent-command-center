'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { getLatestServicesMetrics, getMaxMetricSamples } = require('../../lib/time-slot-metrics')

test('the max across services at each entry', () => {
  const entries = [
    { timestamp: 1, metrics: { a: { elu: 0.2, heap: 100 }, b: { elu: 0.5, heap: 50 } } },
    { timestamp: 2, metrics: { a: { elu: 0.7, heap: 300 }, b: { elu: 0.1, heap: 60 } } }
  ]
  assert.deepEqual(getMaxMetricSamples(entries, 'elu'), [
    { timestamp: 1, value: 0.5 },
    { timestamp: 2, value: 0.7 }
  ])
  assert.deepEqual(getMaxMetricSamples(entries, 'heap'), [
    { timestamp: 1, value: 100 },
    { timestamp: 2, value: 300 }
  ])
})

test('a listed service without a value counts with its last value', () => {
  const entries = [
    { timestamp: 1, metrics: { a: { elu: 0.9 }, b: { elu: 0.2 } } },
    { timestamp: 2, metrics: { a: {}, b: { elu: 0.3 } } }
  ]
  assert.deepEqual(getMaxMetricSamples(entries, 'elu'), [
    { timestamp: 1, value: 0.9 },
    { timestamp: 2, value: 0.9 }
  ])
})

test('a removed service no longer counts', () => {
  const entries = [
    { timestamp: 1, metrics: { a: { elu: 0.9 }, b: { elu: 0.2 } } },
    { timestamp: 2, metrics: { b: {} } },
    { timestamp: 3, metrics: { c: {} } }
  ]
  assert.deepEqual(getMaxMetricSamples(entries, 'elu'), [
    { timestamp: 1, value: 0.9 },
    { timestamp: 2, value: 0.2 },
    { timestamp: 3, value: null }
  ])
})

test('entries without metrics, and a metric no service has, give null', () => {
  const entries = [
    { timestamp: 1 },
    { timestamp: 2, metrics: { a: { elu: 0.4 } } }
  ]
  assert.deepEqual(getMaxMetricSamples(entries, 'elu'), [
    { timestamp: 1, value: null },
    { timestamp: 2, value: 0.4 }
  ])
  assert.deepEqual(getMaxMetricSamples(entries, 'heap'), [
    { timestamp: 1, value: null },
    { timestamp: 2, value: null }
  ])
})

test('the latest metrics hold the last values of the services listed last', () => {
  const entries = [
    { timestamp: 1, metrics: { a: { elu: 0.9, heap: 10 }, b: { elu: 0.2, heap: 20 } } },
    { timestamp: 2, metrics: { a: { elu: 0.5 }, c: { heap: 30 } } },
    { timestamp: 3, metrics: { a: {}, c: {} } }
  ]
  assert.deepEqual(getLatestServicesMetrics(entries), {
    a: { elu: 0.5, heap: 10 },
    c: { heap: 30 }
  })
  assert.deepEqual(getLatestServicesMetrics([]), {})
  assert.deepEqual(getLatestServicesMetrics([{ timestamp: 1 }]), {})
})
