'use strict'

const Redis = require('iovalkey')
const { scanKeys } = require('../../../lib/redis-utils')
const {
  ALERTS_PREFIX,
  PERF_HISTORY_PREFIX,
  CLUSTERS_PREFIX,
  LAST_SCALING_PREFIX,
  SOFT_LIMITS_PREFIX,
  BUCKET_PREFIX
} = require('./store-constants')

// A time slot bucket entry: `timestamp:unclamped:actual:rps:metrics`, rps (the application's requests per second) empty
// without a value, the metrics as JSON (those of each live service, { [serviceId]: { elu, heap, rps } }).
function serializeTimeSlotEntry ({ timestamp, unclamped, actual, rps = null, metrics = {} }) {
  return `${timestamp}:${unclamped}:${actual}:${rps ?? ''}:${JSON.stringify(metrics)}`
}

// An entry written before the requests per second and the metrics were added has neither: its rps is null and its
// metrics are {}.
function parseTimeSlotEntry (entry) {
  const [timestamp, unclamped, actual, rpsValue = ''] = entry.split(':', 4)
  const metricsStart = timestamp.length + unclamped.length + actual.length + rpsValue.length + 4

  let rps = null
  if (rpsValue !== '') {
    rps = Number(rpsValue)
  }

  let metrics = {}
  if (metricsStart < entry.length) {
    metrics = JSON.parse(entry.slice(metricsStart))
  }

  return {
    timestamp: Number(timestamp),
    unclamped: Number(unclamped),
    actual: Number(actual),
    rps,
    metrics
  }
}

class Store {
  constructor (redisUrl, log, options = {}) {
    this.valkey = new Redis(redisUrl, {
      enableAutoPipelining: true
    })
    this.log = log
    this.alertRetention = options.alertRetention || 60 // 1 minutes in seconds
  }

  #scopedKey (prefix, applicationId, controllerId = null) {
    if (controllerId) {
      return `${prefix}${applicationId}:${controllerId}`
    }
    return `${prefix}${applicationId}`
  }

  async close () {
    if (this.valkey) {
      await this.valkey.quit()
      this.valkey = null
    }
  }

  async #getAlertsByPattern (pattern, timeWindow = 0) {
    const keys = await scanKeys(this.valkey, pattern)

    if (keys.length === 0) {
      return []
    }

    const now = Date.now()
    const alerts = []

    const pipeline = this.valkey.pipeline()
    for (const key of keys) {
      pipeline.get(key)
    }
    const results = await pipeline.exec()

    for (let i = 0; i < results.length; i++) {
      const [err, value] = results[i]
      if (err || !value) continue

      try {
        const alert = JSON.parse(value)
        if (timeWindow > 0 && (now - alert.timestamp) > timeWindow) {
          continue
        }
        alerts.push(alert)
      } catch (err) {
        this.log.error({ err, key: keys[i] }, 'Failed to parse alert')
      }
    }

    return alerts.sort((a, b) => a.timestamp - b.timestamp)
  }

  async saveAlert (alert) {
    const { applicationId, podId } = alert
    if (!applicationId || !podId) {
      const missingFields = []
      if (!applicationId) missingFields.push('applicationId')
      if (!podId) missingFields.push('podId')
      throw new Error('Missing required fields: ' + missingFields.join(', '))
    }

    if (alert.healthHistory && !Array.isArray(alert.healthHistory)) {
      this.log.warn({ podId, applicationId }, 'healthHistory is not an array, converting to empty array')
      alert.healthHistory = []
    }

    const timestamp = Date.now()
    const alertWithTimestamp = {
      ...alert,
      timestamp
    }

    const timestampStr = timestamp.toString().padStart(13, '0') // to be "sortable"
    const alertKey = `${ALERTS_PREFIX}{app:${applicationId}}:pod:${podId}:${timestampStr}`

    const alertStr = JSON.stringify(alertWithTimestamp)
    await this.valkey.set(alertKey, alertStr, 'EX', this.alertRetention)
  }

  async getAlertsByApplicationId (applicationId, timeWindow = 0) {
    if (!applicationId) {
      return []
    }

    const pattern = `${ALERTS_PREFIX}{app:${applicationId}}:pod:*`
    return this.#getAlertsByPattern(pattern, timeWindow)
  }

  async getAlertsByPodId (podId, timeWindow = 0) {
    if (!podId) {
      return []
    }

    const pattern = `${ALERTS_PREFIX}{app:*}:pod:${podId}:*`
    return this.#getAlertsByPattern(pattern, timeWindow)
  }

  async loadPerfHistory (applicationId, controllerId = null) {
    try {
      const key = this.#scopedKey(PERF_HISTORY_PREFIX, applicationId, controllerId)
      const historyStr = await this.valkey.get(key)
      if (!historyStr) {
        return []
      }
      return JSON.parse(historyStr)
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to load performance history')
      return []
    }
  }

  async savePerfHistory (applicationId, history, controllerId = null) {
    try {
      const key = this.#scopedKey(PERF_HISTORY_PREFIX, applicationId, controllerId)
      await this.valkey.set(key, JSON.stringify(history))
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to save performance history')
    }
  }

  async addPerfHistoryEvent (applicationId, event, maxHistoryEvents = 10, controllerId = null) {
    const history = await this.loadPerfHistory(applicationId, controllerId)
    history.push(event)

    history.sort((a, b) => b.timestamp - a.timestamp)

    if (history.length > maxHistoryEvents) {
      history.length = maxHistoryEvents
    }

    await this.savePerfHistory(applicationId, history, controllerId)
    return history
  }

  async loadClusters (applicationId, controllerId = null) {
    try {
      const key = this.#scopedKey(CLUSTERS_PREFIX, applicationId, controllerId)
      const clustersStr = await this.valkey.get(key)
      if (!clustersStr) {
        return []
      }
      return JSON.parse(clustersStr)
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to load clusters')
      return []
    }
  }

  async saveClusters (applicationId, clusters, controllerId = null) {
    try {
      const key = this.#scopedKey(CLUSTERS_PREFIX, applicationId, controllerId)
      await this.valkey.set(key, JSON.stringify(clusters))
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to save clusters')
    }
  }

  async getLastScalingTime (applicationId, direction, controllerId = null) {
    try {
      const key = controllerId
        ? `${LAST_SCALING_PREFIX}${applicationId}:${controllerId}:${direction}`
        : `${LAST_SCALING_PREFIX}${applicationId}:${direction}`
      const timeStr = await this.valkey.get(key)
      return timeStr ? Number(timeStr) : 0
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to get last scaling time')
      return 0
    }
  }

  async saveLastScalingTime (applicationId, time, direction, controllerId = null) {
    try {
      const key = controllerId
        ? `${LAST_SCALING_PREFIX}${applicationId}:${controllerId}:${direction}`
        : `${LAST_SCALING_PREFIX}${applicationId}:${direction}`
      await this.valkey.set(key, time.toString())
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to save last scaling time')
    }
  }

  async saveSoftLimits (applicationId, limits, ttlSeconds) {
    try {
      const key = `${SOFT_LIMITS_PREFIX}${applicationId}`
      const payload = JSON.stringify({ ...limits, computedAt: Date.now() })
      if (ttlSeconds && ttlSeconds > 0) {
        await this.valkey.set(key, payload, 'EX', Math.ceil(ttlSeconds))
      } else {
        await this.valkey.set(key, payload)
      }
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to save soft limits')
    }
  }

  async getSoftLimits (applicationId) {
    try {
      const key = `${SOFT_LIMITS_PREFIX}${applicationId}`
      const str = await this.valkey.get(key)
      return str ? JSON.parse(str) : null
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to get soft limits')
      return null
    }
  }

  async clearSoftLimits (applicationId) {
    try {
      await this.valkey.del(`${SOFT_LIMITS_PREFIX}${applicationId}`)
    } catch (err) {
      this.log.error({ err, applicationId }, 'Failed to clear soft limits')
    }
  }

  #bucketKeys (applicationId) {
    return {
      pointer: `${BUCKET_PREFIX}${applicationId}`,
      targets: `${BUCKET_PREFIX}${applicationId}:targets`
    }
  }

  async #executeValkeyTransaction (transaction) {
    const results = await transaction.exec()
    for (const [error] of results) {
      if (error) throw error
    }
  }

  async getTimeSlotBucket (applicationId) {
    const { pointer, targets } = this.#bucketKeys(applicationId)
    const pointerStr = await this.valkey.get(pointer)
    if (!pointerStr) return null

    const { slotStart, isFirst: isFirstTimeSlot } = JSON.parse(pointerStr)
    const raw = await this.valkey.lrange(targets, 0, -1)
    const parsed = raw.map(parseTimeSlotEntry)
    return { slotStart, isFirstTimeSlot, targets: parsed }
  }

  async createTimeSlotBucket ({
    applicationId,
    slotStart,
    isFirstTimeSlot,
    initialPodCounts,
    ttlSeconds
  }) {
    const { pointer, targets } = this.#bucketKeys(applicationId)
    const transaction = this.valkey.multi()
    transaction.set(pointer, JSON.stringify({ slotStart, isFirst: isFirstTimeSlot }), 'EX', ttlSeconds)
    transaction.del(targets)
    if (initialPodCounts) {
      transaction.rpush(targets, serializeTimeSlotEntry(initialPodCounts))
      transaction.expire(targets, ttlSeconds)
    }
    await this.#executeValkeyTransaction(transaction)
  }

  async appendTimeSlotBucket ({
    applicationId,
    timestamp,
    unclamped,
    actual,
    rps,
    metrics,
    ttlSeconds
  }) {
    const { pointer, targets } = this.#bucketKeys(applicationId)
    const transaction = this.valkey.multi()
    transaction.rpush(targets, serializeTimeSlotEntry({ timestamp, unclamped, actual, rps, metrics }))
    transaction.expire(targets, ttlSeconds)
    transaction.expire(pointer, ttlSeconds)
    await this.#executeValkeyTransaction(transaction)
  }

  async clearBucket (applicationId) {
    const { pointer, targets } = this.#bucketKeys(applicationId)
    await this.valkey.del(pointer, targets)
  }
}

module.exports = Store
