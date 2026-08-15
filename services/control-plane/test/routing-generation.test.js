'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { startControlPlane } = require('./helper')

// Against the real database, because the invariant under test IS the database's:
// a counter incremented under a per-application advisory lock, read back in the
// same statement as the versions it stamps. A mock would only assert that the
// code calls the SQL it was written to call.
const env = { PLT_FEATURE_SKEW_PROTECTION: 'true' }

async function generationOf (controlPlane, appLabel) {
  const { routingGeneration } = await controlPlane.getDesiredRouting(appLabel, 'none')
  return routingGeneration
}

test('registering the first version creates a routing generation', async (t) => {
  const controlPlane = await startControlPlane(t, {}, env)
  const appLabel = `gen-app-${Date.now()}`

  const before = await generationOf(controlPlane, appLabel)
  assert.strictEqual(before, null, 'an application with no history has no generation')

  await controlPlane.registerVersion({
    applicationId: (await controlPlane.testApi.saveInstance(appLabel, 'img:v1', 'pod-v1')).application.id,
    deploymentId: null,
    appLabel,
    versionLabel: 'v1',
    controllerName: `${appLabel}-v1`,
    serviceName: `${appLabel}-v1`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: '/',
    hostname: null
  }, { logger: controlPlane.log })

  const afterFirst = await generationOf(controlPlane, appLabel)
  assert.ok(Number.isFinite(afterFirst), 'registering a version creates the counter')
  assert.ok(afterFirst > 0)
})

test('the generation survives having no routable versions left', async (t) => {
  // The regression this guards: the counter used to be reachable only through a
  // version row, so once every version expired the generation read back as null
  // and any later plan was refused against generation-stamped listener rules.
  const controlPlane = await startControlPlane(t, {}, env)
  const appLabel = `gen-empty-${Date.now()}`

  const { application, deployment } = await controlPlane.testApi.saveInstance(appLabel, 'img:v1', 'pod-v1')
  await controlPlane.saveSkewPolicy(application.id, { requiresApproval: true })
  await controlPlane.registerVersion({
    applicationId: application.id,
    deploymentId: deployment.id,
    appLabel,
    versionLabel: 'v1',
    controllerName: `${appLabel}-v1`,
    serviceName: `${appLabel}-v1`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: '/',
    hostname: null
  }, { logger: controlPlane.log })

  const withVersion = await generationOf(controlPlane, appLabel)
  assert.ok(Number.isFinite(withVersion))

  await controlPlane.rejectVersion(appLabel, 'v1', { logger: controlPlane.log })

  const current = await controlPlane.getCurrentRouting(appLabel)
  assert.strictEqual(current.productionVersion, null)
  assert.deepStrictEqual(current.drainingVersions, [])
  assert.deepStrictEqual(current.stagedVersions, [])
  assert.ok(current.routingGeneration > withVersion,
    'the counter is read from routing_generations, not from a version row')
})

test('the generation rises across successive registrations', async (t) => {
  const controlPlane = await startControlPlane(t, {}, env)
  const appLabel = `gen-monotonic-${Date.now()}`

  const { application } = await controlPlane.testApi.saveInstance(appLabel, 'img:v1', 'pod-v1')
  const base = { applicationId: application.id, deploymentId: null, appLabel, namespace: 'platformatic', pathPrefix: '/', hostname: null, servicePort: 3042 }

  const seen = []
  for (const versionLabel of ['v1', 'v2', 'v3']) {
    await controlPlane.registerVersion({
      ...base,
      versionLabel,
      controllerName: `${appLabel}-${versionLabel}`,
      serviceName: `${appLabel}-${versionLabel}`
    }, { logger: controlPlane.log })
    seen.push(await generationOf(controlPlane, appLabel))
  }

  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] > seen[i - 1],
      `generation must rise on every transition (${seen[i - 1]} -> ${seen[i]})`)
  }
})
