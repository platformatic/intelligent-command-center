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

test('entrypoint lookup skips a pending-apply deployment that has no application state yet', async () => {
  const { getEntrypoints } = require('../lib/control-plane')
  const stateLookups = []
  const controlPlane = {
    // Newest first: the version being deployed has no state yet, the active one has
    getDeployments: async () => [
      { id: 'dpl-new', applicationStateId: null },
      { id: 'dpl-active', applicationStateId: 'state-active' }
    ],
    getApplicationStateById: async ({ id }) => {
      stateLookups.push(id)
      return { state: { services: [{ id: 'composer', entrypoint: true }, { id: 'next' }] } }
    }
  }
  const logger = { info () {}, warn () {}, error () {} }

  const entrypoints = await getEntrypoints(controlPlane, 'app-id', logger)

  assert.deepEqual(entrypoints, ['composer'])
  assert.deepEqual(stateLookups, ['state-active'])
})

test('entrypoint lookup continues past a full page of pending deployments', async () => {
  const { getEntrypoints } = require('../lib/control-plane')
  const requests = []
  const pendingDeployments = Array.from({ length: 5 }, (_, index) => ({
    id: `dpl-pending-${index}`,
    applicationStateId: null
  }))
  const controlPlane = {
    getDeployments: async (request) => {
      requests.push(request)
      return request.offset === 0
        ? pendingDeployments
        : [{ id: 'dpl-active', applicationStateId: 'state-active' }]
    },
    getApplicationStateById: async () => ({
      state: { services: [{ id: 'composer', entrypoint: true }] }
    })
  }
  const logger = { info () {}, warn () {}, error () {} }

  const entrypoints = await getEntrypoints(controlPlane, 'app-id', logger)

  assert.deepEqual(entrypoints, ['composer'])
  assert.deepEqual(requests.map(request => request.offset), [0, 5])
})

test('entrypoint lookup fails cleanly when no deployment has a state, without querying a null id', async () => {
  const { getEntrypoints } = require('../lib/control-plane')
  const stateLookups = []
  const controlPlane = {
    getDeployments: async () => [{ id: 'dpl-new', applicationStateId: null }],
    getApplicationStateById: async ({ id }) => {
      stateLookups.push(id)
      return null
    }
  }
  const logger = { info () {}, warn () {}, error () {} }

  await assert.rejects(
    () => getEntrypoints(controlPlane, 'app-id', logger),
    /No application state found for application app-id/
  )
  assert.deepEqual(stateLookups, [])
})

test('entrypoint lookup returns every entrypoint, or none', async () => {
  const { getEntrypoints } = require('../lib/control-plane')
  const logger = { info () {}, warn () {}, error () {} }
  let services = [{ id: 'api', entrypoint: true }, { id: 'next', entrypoint: false }, { id: 'admin', entrypoint: true }]
  const controlPlane = {
    getDeployments: async () => [{ id: 'dpl', applicationStateId: 'state' }],
    getApplicationStateById: async () => ({ state: { services } })
  }
  assert.deepEqual(await getEntrypoints(controlPlane, 'app-id', logger), ['api', 'admin'])

  services = [{ id: 'next', entrypoint: false }]
  assert.deepEqual(await getEntrypoints(controlPlane, 'app-id', logger), [])
})
