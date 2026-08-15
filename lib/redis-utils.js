'use strict'

/**
 * Scan Redis keys using SCAN command (safe alternative to KEYS)
 * Compatible with AWS ElastiCache Serverless restrictions
 *
 * @param {Object} redis - Redis/Valkey client instance
 * @param {string} pattern - Key pattern to match (e.g., 'prefix:*')
 * @param {number} count - Number of keys to return per iteration (default: 100)
 * @returns {Promise<string[]>} Array of matching keys
 */
async function scanKeys (redis, pattern, count = 100) {
  const keys = []
  let cursor = '0'

  while (true) {
    const [nextCursor, batch] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', count)
    keys.push(...batch)
    cursor = nextCursor

    if (cursor === '0') {
      break
    }
  }

  return keys
}

/**
 * Delete every key, one SCAN batch at a time (safe alternative to FLUSHALL,
 * which AWS ElastiCache Serverless disallows).
 *
 * SCAN iterates buckets rather than keys, so a batch can legitimately come
 * back empty while the iteration is still in progress. Only a cursor back at
 * '0' means the keyspace has been fully walked.
 *
 * @param {Object} redis - Redis/Valkey client instance
 * @param {number} count - Buckets to scan per iteration (default: 100)
 */
async function flushall (redis, count = 100) {
  let cursor = '0'

  do {
    const [nextCursor, batch] = await redis.scan(cursor, 'COUNT', count)
    cursor = nextCursor

    if (batch.length > 0) {
      const pipeline = redis.pipeline()
      for (const key of batch) {
        pipeline.del(key)
      }
      await pipeline.exec()
    }
  } while (cursor !== '0')
}

module.exports = {
  scanKeys,
  flushall
}
