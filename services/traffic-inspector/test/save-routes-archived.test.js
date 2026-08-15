'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { startTrafficInspector, startControlPlaneMock } = require('./helper')
const { scanKeys } = require('../../../lib/redis-utils')

test('should ignore routes reported for an archived application', async (t) => {
  const archivedApplicationId = randomUUID()

  const controlPlaneUrl = await startControlPlaneMock(t, {
    archived: [archivedApplicationId]
  })
  const trafficInspector = await startTrafficInspector(t, {}, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl
  })

  const { statusCode, body } = await trafficInspector.inject({
    method: 'POST',
    url: '/routes',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      routes: [
        {
          applicationId: archivedApplicationId,
          serviceId: 'test-app-1-service-1',
          url: '/products/42',
          route: '/products/:id'
        }
      ]
    })
  })

  // A runtime reporting after its application was archived is expected, not an
  // error: the request succeeds but nothing is stored.
  assert.strictEqual(statusCode, 200, body)

  const routesKeys = await scanKeys(
    trafficInspector.redis, `traffic-inspector:url-routes:${archivedApplicationId}:*`
  )
  assert.strictEqual(routesKeys.length, 0)
})

test('should keep routes of active applications in a mixed batch', async (t) => {
  const archivedApplicationId = randomUUID()
  const activeApplicationId = randomUUID()

  const controlPlaneUrl = await startControlPlaneMock(t, {
    archived: [archivedApplicationId]
  })
  const trafficInspector = await startTrafficInspector(t, {}, {
    PLT_CONTROL_PLANE_URL: controlPlaneUrl
  })

  const { statusCode, body } = await trafficInspector.inject({
    method: 'POST',
    url: '/routes',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      routes: [
        {
          applicationId: archivedApplicationId,
          serviceId: 'archived-service',
          url: '/products/42',
          route: '/products/:id'
        },
        {
          applicationId: activeApplicationId,
          serviceId: 'active-service',
          url: '/orders/7',
          route: '/orders/:id'
        }
      ]
    })
  })

  assert.strictEqual(statusCode, 200, body)

  const archivedKeys = await scanKeys(
    trafficInspector.redis, `traffic-inspector:url-routes:${archivedApplicationId}:*`
  )
  assert.strictEqual(archivedKeys.length, 0)

  const activeKeys = await scanKeys(
    trafficInspector.redis, `traffic-inspector:url-routes:${activeApplicationId}:*`
  )
  assert.strictEqual(activeKeys.length, 1)

  const route = await trafficInspector.redis.get(activeKeys[0])
  assert.strictEqual(route, '/orders/:id')
})
