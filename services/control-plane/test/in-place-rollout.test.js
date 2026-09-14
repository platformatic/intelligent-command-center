'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setTimeout: sleep } = require('node:timers/promises')
const { randomUUID } = require('node:crypto')
const {
  startControlPlane,
  startActivities,
  startMetrics,
  startMachinist,
  startMainService,
  startCompliance,
  startScaler
} = require('./helper')

// A Deployment rolled to a new image instead of one Deployment per version.
// Against the real database: what these tests protect is the state the version
// registry ends up in, and the teardown decisions read from it.

const ctx = { logger: { info () {}, warn () {}, error () {}, debug () {} } }

async function startApp (t, { provider = 'k8s', env = {} } = {}) {
  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const calls = { applyHTTPRoute: [], applyRoutePlan: [], scale: [], deleteController: [], deleteService: [] }
  await startMachinist(t, {
    provider,
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] },
      ...(provider === 'ecs' ? { providerMetadata: { listenerArn: 'arn:listener' } } : {})
    }],
    applyHTTPRoute: (namespace, httpRoute) => { calls.applyHTTPRoute.push(httpRoute); return httpRoute },
    applyRoutePlan: (namespace, plan) => { calls.applyRoutePlan.push(plan); return {} },
    updateControllerReplicas: (namespace, name, replicas) => { calls.scale.push({ namespace, name, replicas }) },
    deleteController: (namespace, name) => { calls.deleteController.push({ namespace, name }); return { status: 'Success' } },
    deleteService: (namespace, name) => { calls.deleteService.push({ namespace, name }); return { status: 'Success' } }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    ...(provider === 'ecs' ? { PLT_MACHINIST_PROVIDER: 'ecs', PLT_SKEW_DEFAULT_ROUTING_MODE: 'query' } : {}),
    ...env
  })
  return { controlPlane, calls }
}

// One application per test, and one ICC deployment per image, as registration
// would create them.
function appFor (controlPlane, appLabel) {
  let application = null
  return {
    async deploymentOf (image) {
      const saved = await controlPlane.testApi.saveInstance(appLabel, image, randomUUID())
      application = saved.application
      return saved.deployment
    },
    get id () { return application.id }
  }
}

// registerVersion as instances.js calls it for a pod carrying no version label:
// the label is the baked deployment id, and the workload is the app's one
// Deployment.
async function registerRolled (controlPlane, app, { image, buildDeploymentId, ...overrides }) {
  const deployment = await app.deploymentOf(image)
  return controlPlane.registerVersion({
    applicationId: app.id,
    deploymentId: deployment.id,
    appLabel: overrides.appLabel,
    versionLabel: buildDeploymentId,
    buildDeploymentId,
    autoVersioned: true,
    controllerName: overrides.appLabel,
    serviceName: `${overrides.appLabel}-svc`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: `/${overrides.appLabel}`,
    hostname: null,
    ...overrides
  }, ctx)
}

async function versionsOf (controlPlane, appLabel) {
  return controlPlane.platformatic.entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } },
    orderBy: [{ field: 'createdAt', direction: 'asc' }]
  })
}

async function rolloutAudits (controlPlane, applicationId) {
  return controlPlane.platformatic.entities.versionAudit.find({
    where: { applicationId: { eq: applicationId }, reason: { eq: 'in-place-rollout' } }
  })
}

test('an undeclared version rolled in place joins the live version of its workload', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `rolled-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'img-b' })

  assert.strictEqual(result.isNew, false)
  assert.strictEqual(result.inPlace, true)
  assert.strictEqual(result.versionLabel, 'img-a')
  assert.strictEqual(result.targetStatus, 'active')
  assert.deepStrictEqual(result.drainingVersions, [])
  // The build id no longer matches the label, so nothing claims it is pinnable.
  assert.strictEqual(result.activeVersion.queryCapable, false)

  const versions = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].status, 'active')
  assert.strictEqual(versions[0].buildDeploymentId, 'img-b')

  const deployments = await controlPlane.platformatic.entities.deployment.find({ where: { id: { eq: versions[0].deploymentId } } })
  assert.strictEqual(deployments[0].imageId, 'img:2')

  const audits = await rolloutAudits(controlPlane, app.id)
  assert.strictEqual(audits.length, 1)
  assert.strictEqual(audits[0].event, 'registered')
  assert.strictEqual(audits[0].detail.before.buildDeploymentId, 'img-a')
  assert.strictEqual(audits[0].detail.after.buildDeploymentId, 'img-b')
})

test('replicas of the rolled image do not record the rollout again', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `replicas-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  const rolled = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'img-b' })
  // The same pod's ICC deployment, as a second replica would carry.
  const again = await controlPlane.registerVersion({
    applicationId: app.id,
    deploymentId: (await versionsOf(controlPlane, appLabel))[0].deploymentId,
    appLabel,
    versionLabel: 'img-b',
    buildDeploymentId: 'img-b',
    autoVersioned: true,
    controllerName: appLabel,
    serviceName: `${appLabel}-svc`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: `/${appLabel}`,
    hostname: null
  }, ctx)

  assert.strictEqual(rolled.inPlace, true)
  assert.strictEqual(again.inPlace, true)
  assert.strictEqual((await versionsOf(controlPlane, appLabel)).length, 1)
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 1)
})

test('a caller that resolved the workload version ahead of registration refreshes it', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `resolved-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  // instances.js resolves the label before registering and flags the rollout.
  const result = await registerRolled(controlPlane, app, {
    appLabel, image: 'img:2', buildDeploymentId: 'img-b', versionLabel: 'img-a', inPlace: true
  })

  assert.strictEqual(result.inPlace, true)
  const [version] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(version.buildDeploymentId, 'img-b')
})

test('a declared version on a shared workload is still a version of its own', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `declared-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false })
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false })

  assert.strictEqual(result.isNew, true)
  const versions = await versionsOf(controlPlane, appLabel)
  assert.deepStrictEqual(versions.map(v => [v.versionLabel, v.status]), [['v1', 'draining'], ['v2', 'active']])
})

test('an expired version on the workload does not capture a new image', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `expired-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  // A per-version workload supersedes it, and it expires.
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false, controllerName: `${appLabel}-v2`, serviceName: `${appLabel}-v2` })
  const expired = await controlPlane.expireVersion(appLabel, 'img-a', ctx)
  assert.strictEqual(expired.expired, true)

  // The old Deployment is reused for a new image: a new version, since nothing
  // live runs on it.
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:3', buildDeploymentId: 'img-c' })
  assert.strictEqual(result.isNew, true)
  const labels = (await versionsOf(controlPlane, appLabel)).map(v => [v.versionLabel, v.status])
  assert.deepStrictEqual(labels, [['img-a', 'expired'], ['v2', 'draining'], ['img-c', 'active']])
})

test('a workload of the same name in another namespace is not the same workload', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `namespaced-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'img-b', namespace: 'staging' })

  assert.strictEqual(result.isNew, true)
  assert.strictEqual((await versionsOf(controlPlane, appLabel)).length, 2)
})

test('a straggler pod of an earlier rollout does not move the version back', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `straggler-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:a', buildDeploymentId: 'img-a' })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:b', buildDeploymentId: 'img-b' })
  const [afterB] = await versionsOf(controlPlane, appLabel)
  await registerRolled(controlPlane, app, { appLabel, image: 'img:c', buildDeploymentId: 'img-c' })
  const [afterC] = await versionsOf(controlPlane, appLabel)
  assert.notStrictEqual(afterC.deploymentId, afterB.deploymentId)

  // A pod of B registering while C replaces it: its ICC deployment is the
  // older one.
  const late = await controlPlane.registerVersion({
    applicationId: app.id,
    deploymentId: afterB.deploymentId,
    appLabel,
    versionLabel: 'img-b',
    buildDeploymentId: 'img-b',
    autoVersioned: true,
    controllerName: appLabel,
    serviceName: `${appLabel}-svc`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: `/${appLabel}`,
    hostname: null
  }, ctx)
  assert.strictEqual(late.inPlace, true)
  const [afterLate] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(afterLate.deploymentId, afterC.deploymentId)
  assert.strictEqual(afterLate.buildDeploymentId, 'img-c')

  // A rollback to B's image is a new ICC deployment, and moves forward.
  await registerRolled(controlPlane, app, { appLabel, image: 'img:b-again', buildDeploymentId: 'img-b' })
  const [afterRollback] = await versionsOf(controlPlane, appLabel)
  assert.notStrictEqual(afterRollback.deploymentId, afterC.deploymentId)
  assert.strictEqual(afterRollback.buildDeploymentId, 'img-b')
  assert.strictEqual((await versionsOf(controlPlane, appLabel)).length, 1)
})

test('moving from an in-place workload to per-version workloads drains and tears down the old one', async (t) => {
  const { controlPlane, calls } = await startApp(t)
  const appLabel = `migrating-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'img-a' })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false, controllerName: `${appLabel}-v2`, serviceName: `${appLabel}-v2` })

  const [old] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(old.status, 'draining')

  // Nothing live shares the old workload, so expiry scales it down as before.
  const result = await controlPlane.expireAndCleanup(old, ctx)
  assert.strictEqual(result.expired, true)
  assert.strictEqual(result.workloadShared, undefined)
  assert.deepStrictEqual(calls.scale, [{ namespace: 'platformatic', name: appLabel, replicas: 0 }])
})

test('expireAndCleanup leaves a workload another live version runs on', async (t) => {
  const { controlPlane, calls } = await startApp(t)
  const appLabel = `shared-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  // Declared labels on one Deployment: the state an older ICC, or a declared
  // rollout, leaves behind.
  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false })
  await controlPlane.saveSkewPolicy(app.id, { autoCleanup: true })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false })
  const [v1] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(v1.status, 'draining')
  calls.applyHTTPRoute.length = 0

  const result = await controlPlane.expireAndCleanup(v1, ctx)

  assert.strictEqual(result.expired, true)
  assert.strictEqual(result.workloadShared, true)
  const versions = await versionsOf(controlPlane, appLabel)
  assert.deepStrictEqual(versions.map(v => [v.versionLabel, v.status]), [['v1', 'expired'], ['v2', 'active']])

  // The route was rebuilt around v2 alone.
  assert.strictEqual(calls.applyHTTPRoute.length, 1)
  assert.strictEqual(calls.applyHTTPRoute[0].spec.rules.length, 1)
  assert.strictEqual(calls.applyHTTPRoute[0].spec.rules[0].backendRefs[0].name, `${appLabel}-svc`)

  // Nothing touched the workload.
  assert.deepStrictEqual(calls.scale, [])
  assert.deepStrictEqual(calls.deleteController, [])
  assert.deepStrictEqual(calls.deleteService, [])
})

test('expireAndCleanup still deletes a Service only the expiring version used', async (t) => {
  const { controlPlane, calls } = await startApp(t)
  const appLabel = `private-svc-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false, serviceName: `${appLabel}-v1` })
  await controlPlane.saveSkewPolicy(app.id, { autoCleanup: true })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false, serviceName: `${appLabel}-v2` })
  const [v1] = await versionsOf(controlPlane, appLabel)

  const result = await controlPlane.expireAndCleanup(v1, ctx)

  assert.strictEqual(result.expired, true)
  assert.deepStrictEqual(calls.scale, [])
  assert.deepStrictEqual(calls.deleteController, [])
  assert.deepStrictEqual(calls.deleteService, [{ namespace: 'platformatic', name: `${appLabel}-v1` }])
})

test('expireAndCleanup leaves a shared ECS service running', async (t) => {
  const { controlPlane, calls } = await startApp(t, { provider: 'ecs' })
  const appLabel = `ecs-shared-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  // ECS routes by hostname only; the controller is the ECS service itself.
  const hostname = `${appLabel}.example.com`
  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false, hostname, pathPrefix: '/' })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false, hostname, pathPrefix: '/' })
  const [v1] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(v1.status, 'draining')

  const result = await controlPlane.expireAndCleanup(v1, ctx)

  assert.strictEqual(result.expired, true)
  assert.strictEqual(result.workloadShared, true)
  assert.ok(calls.applyRoutePlan.length >= 1)
  assert.deepStrictEqual(calls.scale, [])
})

test('the advise-mode expire plan keeps a shared workload and deletes a private Service', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `advise-plan-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false, serviceName: `${appLabel}-v1` })
  await controlPlane.saveSkewPolicy(app.id, { autoCleanup: true })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false, serviceName: `${appLabel}-v2` })

  const plan = await controlPlane.planVersionActuation(app.id, 'v1', ctx)
  assert.strictEqual(plan.intent, 'expire')
  const workloadSteps = plan.steps.filter(s => s.kind === 'Deployment' || s.kind === 'Service')
  assert.deepStrictEqual(workloadSteps.map(s => [s.kind, s.action]), [['Deployment', 'keep'], ['Service', 'delete']])
  assert.strictEqual(workloadSteps[0].command, null)
  assert.match(workloadSteps[0].description, /still runs v2/)
  assert.match(workloadSteps[1].command, new RegExp(`delete service/${appLabel}-v1`))

  // Both shared: one keep step each, and nothing to apply.
  const both = appFor(controlPlane, `${appLabel}-b`)
  await registerRolled(controlPlane, both, { appLabel: `${appLabel}-b`, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false })
  await controlPlane.saveSkewPolicy(both.id, { autoCleanup: true })
  await registerRolled(controlPlane, both, { appLabel: `${appLabel}-b`, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false })
  const bothPlan = await controlPlane.planVersionActuation(both.id, 'v1', ctx)
  const bothSteps = bothPlan.steps.filter(s => s.kind === 'Deployment' || s.kind === 'Service')
  assert.deepStrictEqual(bothSteps.map(s => [s.kind, s.action, s.command, s.manifest]), [['Deployment', 'keep', null, null], ['Service', 'keep', null, null]])
})

test('rejectAndCleanup leaves a staged version\'s shared workload running', async (t) => {
  const { controlPlane, calls } = await startApp(t)
  const appLabel = `reject-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false })
  await controlPlane.saveSkewPolicy(app.id, { requiresApproval: true, autoCleanup: true })
  const staged = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false })
  assert.strictEqual(staged.staged, true)

  const result = await controlPlane.rejectAndCleanup(appLabel, 'v2', ctx)

  assert.strictEqual(result.rejected, true)
  assert.strictEqual(result.workloadShared, true)
  const versions = await versionsOf(controlPlane, appLabel)
  assert.deepStrictEqual(versions.map(v => [v.versionLabel, v.status]), [['v1', 'active'], ['v2', 'expired']])
  assert.deepStrictEqual(calls.scale, [])
  assert.deepStrictEqual(calls.deleteController, [])
  assert.deepStrictEqual(calls.deleteService, [])
})

test('advise mode: the draining checker recommends expiry of a shared workload without a scale command', async (t) => {
  const { controlPlane, calls } = await startApp(t, {
    env: { PLT_SKEW_CHECK_INTERVAL_MS: '50', PLT_SKEW_HTTP_GRACE_PERIOD_MS: '0' }
  })
  const appLabel = `advise-checker-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'v1', versionLabel: 'v1', autoVersioned: false })
  await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'v2', versionLabel: 'v2', autoVersioned: false })
  const [v1] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(v1.status, 'draining')
  await controlPlane.saveSkewPolicy(app.id, { mode: 'advise' })

  // The checker runs on the leader, elected through the database; wait for
  // its recommendation rather than for a fixed time.
  let recommendation = null
  for (let i = 0; i < 100 && !recommendation; i++) {
    await sleep(100)
    const audits = await controlPlane.platformatic.entities.versionAudit.find({
      where: { applicationId: { eq: app.id }, event: { eq: 'recommendation' } }
    })
    recommendation = audits[0] ?? null
  }

  assert.ok(recommendation, 'the checker recommended expiring the draining version')
  assert.strictEqual(recommendation.versionLabel, 'v1')
  assert.strictEqual(recommendation.detail.action, 'expire')
  assert.strictEqual(recommendation.detail.command, undefined)
  assert.deepStrictEqual(recommendation.detail.workloadSharedWith, ['v2'])
  assert.deepStrictEqual(calls.scale, [])
  assert.strictEqual((await versionsOf(controlPlane, appLabel))[0].status, 'draining')
})

test('a new image built with the same baked id moves the version to that image', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `same-baked-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'baked' })
  const [first] = await versionsOf(controlPlane, appLabel)

  // CI reused the id: the label is unchanged, the image is not.
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'baked' })
  assert.strictEqual(result.isNew, false)
  assert.strictEqual(result.versionLabel, 'baked')

  const versions = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(versions.length, 1)
  assert.notStrictEqual(versions[0].deploymentId, first.deploymentId)
  const [deployment] = await controlPlane.platformatic.entities.deployment.find({ where: { id: { eq: versions[0].deploymentId } } })
  assert.strictEqual(deployment.imageId, 'img:2')
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 1)
})

test('the same baked id on a same-named Deployment in another namespace does not move the version', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `other-ns-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: 'baked' })
  const [first] = await versionsOf(controlPlane, appLabel)

  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:2', buildDeploymentId: 'baked', namespace: 'staging' })
  assert.strictEqual(result.isNew, false)

  const versions = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].namespace, 'platformatic')
  assert.strictEqual(versions[0].deploymentId, first.deploymentId)
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 0)
})

test('a re-pushed tag with a new baked id is recorded as a rollout', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `reused-tag-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  await registerRolled(controlPlane, app, { appLabel, image: 'img:latest', buildDeploymentId: 'baked-a' })
  const [first] = await versionsOf(controlPlane, appLabel)

  // The same tag pushed again with new content: ICC keys deployments by the
  // image reference, so the pod lands on the same ICC deployment.
  const result = await registerRolled(controlPlane, app, { appLabel, image: 'img:latest', buildDeploymentId: 'baked-b' })
  assert.strictEqual(result.isNew, false)
  assert.strictEqual(result.versionLabel, 'baked-a')

  const versions = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].deploymentId, first.deploymentId, 'the tag reuses the ICC deployment')
  assert.strictEqual(versions[0].buildDeploymentId, 'baked-b')
  // The running assets carry baked-b, so the version is no longer pinnable as baked-a.
  assert.strictEqual(result.activeVersion.queryCapable, false)
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 1)

  // A late pod of the original image under the same tag: there is no creation
  // time to order it by, and it must not make the version pinnable again.
  const late = await registerRolled(controlPlane, app, { appLabel, image: 'img:latest', buildDeploymentId: 'baked-a' })
  assert.strictEqual(late.isNew, false)
  assert.strictEqual(late.activeVersion.queryCapable, false)

  const [afterLate] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(afterLate.buildDeploymentId, 'baked-b')
  assert.strictEqual(afterLate.deploymentId, first.deploymentId)
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 1)
})

test('a replica only fills in a missing build id, without recording a rollout', async (t) => {
  const { controlPlane } = await startApp(t)
  const appLabel = `backfill-${Date.now()}`
  const app = appFor(controlPlane, appLabel)

  // A version registered before its pods reported a build id.
  await registerRolled(controlPlane, app, { appLabel, image: 'img:1', buildDeploymentId: null, versionLabel: 'plt_backfill' })
  const [first] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(first.buildDeploymentId, null)

  // A replica of the same image, now reporting it.
  const result = await controlPlane.registerVersion({
    applicationId: app.id,
    deploymentId: first.deploymentId,
    appLabel,
    versionLabel: 'plt_backfill',
    buildDeploymentId: 'reported',
    autoVersioned: true,
    controllerName: appLabel,
    serviceName: `${appLabel}-svc`,
    servicePort: 3042,
    namespace: 'platformatic',
    pathPrefix: `/${appLabel}`,
    hostname: null
  }, ctx)

  assert.strictEqual(result.isNew, false)
  const [version] = await versionsOf(controlPlane, appLabel)
  assert.strictEqual(version.buildDeploymentId, 'reported')
  assert.strictEqual(version.deploymentId, first.deploymentId)
  assert.strictEqual((await rolloutAudits(controlPlane, app.id)).length, 0)
})
