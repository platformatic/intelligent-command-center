'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { startCacheManager } = require('./helper')

test('should not start when the cache is enabled without the Valkey connection string', async (t) => {
  await assert.rejects(
    startCacheManager(t, {
      PLT_FEATURE_CACHE: true,
      PLT_APPLICATIONS_VALKEY_CONNECTION_STRING: ''
    }),
    { code: 'PLT_CACHE_MANAGER_MISSING_VALKEY_CONNECTION_STRING' }
  )
})
