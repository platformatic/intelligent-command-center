'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fastify = require('fastify')
const formBody = require('@fastify/formbody')
const { getVersionInstance } = require('../lib/control-plane')
const { startMetrics } = require('./helper')

test('ECS does not resolve a Kubernetes controller for version filtering', async () => {
  let controlPlaneCalled = false
  const controlPlane = {
    getApplicationVersions: async () => {
      controlPlaneCalled = true
      return { versions: [] }
    }
  }

  const instance = await getVersionInstance(
    controlPlane,
    'app-id',
    'dpl_version',
    null,
    'ecs'
  )

  assert.equal(instance, null)
  assert.equal(controlPlaneCalled, false)
})

test('Kubernetes keeps resolving a version to its controller', async () => {
  const controlPlane = {
    getApplicationVersions: async () => ({
      versions: [{ versionLabel: 'dpl_version', controllerName: 'app-v1' }]
    })
  }

  const instance = await getVersionInstance(
    controlPlane,
    'app-id',
    'dpl_version',
    null,
    'k8s'
  )

  assert.equal(instance, 'app-v1')
})

test('ECS versioned Node.js requests filter on the Watt-Extra deployment version', async (t) => {
  const queries = []
  const prometheus = fastify({ keepAliveTimeout: 1 })
  prometheus.register(formBody)
  prometheus.post('/api/v1/query_range', async (req) => {
    queries.push(req.body.query)
    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [{
          metric: {},
          values: [[1721122686.143, '0.123']]
        }]
      }
    }
  })
  await prometheus.listen({ port: 4005 })
  t.after(() => prometheus.close())

  const controlPlane = {
    getDeployments: async () => [{ applicationStateId: 'state-id' }],
    getApplicationStateById: async () => ({
      state: { services: [{ id: 'entrypoint', entrypoint: true }] }
    }),
    getApplicationVersions: async () => {
      throw new Error('ECS must not resolve a Kubernetes controller')
    }
  }
  const server = await startMetrics(t, controlPlane, {
    PLT_MACHINIST_PROVIDER: 'ecs'
  })

  const response = await server.inject({
    method: 'GET',
    url: '/apps/app-id/latency?versionLabel=dpl_version'
  })

  assert.equal(response.statusCode, 200)
  assert.equal(response.json().length, 1)
  assert.equal(queries.length, 3)
  assert.equal(queries.some(query => query.includes('kube_pod_labels')), false)
  assert.equal(queries.every(query => query.includes('deploymentVersion="dpl_version"')), true)
})
