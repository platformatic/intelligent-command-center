'use strict'

// Set a fake K8s token so registerWorkflowApp doesn't bail out in tests
process.env.PLT_K8S_TOKEN = 'test-k8s-token'

const assert = require('node:assert/strict')
const { deriveVersion } = require('../lib/version')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const fastify = require('fastify')
const {
  startControlPlane,
  startActivities,
  startMetrics,
  startMachinist,
  startMainService,
  startCompliance,
  startTrafficInspector,
  startScaler,
  generateMachineHeaders
} = require('./helper')

test('should save an instance of a new application', async (t) => {
  const applicationName = 'test-app'
  const machineId = randomUUID()
  const imageId = randomUUID()

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })

  const complianceRules = []
  await startCompliance(t, {
    saveRule: (ruleName, rule) => {
      complianceRules.push({ ruleName, rule })
    }
  })

  await startMetrics(t)

  const controllers = []
  await startScaler(t, {
    saveMachineController: (controller) => {
      controllers.push(controller)
    }
  })

  const iccUpdates = []
  await startMainService(t, {
    saveIccUpdate: (update) => {
      iccUpdates.push(update)
    }
  })

  const machineLabelsCalls = []
  await startMachinist(t, {
    getMachineDetails: () => ({ image: imageId }),
    setMachineLabels: (machineId, labels) => {
      machineLabelsCalls.push({ machineId, labels })
    }
  })

  const controlPlane = await startControlPlane(t)

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName,
    config,
    scaler,
    httpCache,
    iccServices,
    enableOpenTelemetry,
    enableSlicerInterceptor,
    enableTrafficInterceptor
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, applicationName)
  assert.strictEqual(enableOpenTelemetry, false)
  assert.strictEqual(enableSlicerInterceptor, false)
  assert.strictEqual(enableTrafficInterceptor, false)

  const { resources, httpCacheConfig } = config
  assert.strictEqual(resources.threads, 1)
  assert.strictEqual(resources.heap, 1024)
  assert.deepStrictEqual(resources.services, [])
  assert.strictEqual(httpCacheConfig, null)

  assert.strictEqual(httpCache.clientOpts.host, 'localhost')
  assert.strictEqual(httpCache.clientOpts.port, 6342)
  assert.strictEqual(
    httpCache.clientOpts.username,
    `plt-application-${applicationId}`
  )
  assert.strictEqual(
    httpCache.clientOpts.keyPrefix,
    `${applicationId}:`
  )
  assert.ok(httpCache.clientOpts.password)

  assert.deepStrictEqual(Object.keys(iccServices).sort(), [
    'activities',
    'compliance',
    'cron',
    'metrics',
    'riskEngine',
    'riskManager',
    'riskService',
    'scaler',
    'trafficante', // v2 default
    'userManager'
  ])

  assert.deepStrictEqual(scaler, { version: 'v1' })

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, 1)

  const generation = generations[0]
  assert.strictEqual(generation.version, 1)

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)

  const application = applications[0]
  assert.strictEqual(application.name, applicationName)
  assert.strictEqual(application.id, applicationId)

  const applicationStates = await entities.applicationState.find()
  assert.strictEqual(applicationStates.length, 0)

  const deployments = await entities.deployment.find()
  assert.strictEqual(deployments.length, 1)

  const deployment = deployments[0]
  assert.strictEqual(deployment.applicationId, application.id)
  assert.strictEqual(deployment.applicationStateId, null)
  assert.strictEqual(deployment.namespace, 'platformatic')
  assert.strictEqual(deployment.imageId, imageId)
  assert.strictEqual(deployment.status, 'starting')

  const generationsDeployments = await entities.generationsDeployment.find()
  assert.strictEqual(generationsDeployments.length, 1)

  const foundGenerationDeployment = generationsDeployments[0]
  assert.strictEqual(foundGenerationDeployment.generationId, generation.id)
  assert.strictEqual(foundGenerationDeployment.deploymentId, deployment.id)

  const instances = await entities.instance.find()
  assert.strictEqual(instances.length, 1)

  const instance = instances[0]
  assert.strictEqual(instance.applicationId, application.id)
  assert.strictEqual(instance.deploymentId, deployment.id)
  assert.strictEqual(instance.machineId, machineId)
  assert.strictEqual(instance.status, 'starting')

  const foundAppConfigs = await entities.applicationsConfig.find()
  assert.strictEqual(foundAppConfigs.length, 1)

  const foundAppConfig = foundAppConfigs[0]
  assert.strictEqual(foundAppConfig.applicationId, application.id)
  assert.deepStrictEqual(foundAppConfig.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  const generationsConfigs = await entities.generationsApplicationsConfig.find()
  assert.strictEqual(generationsConfigs.length, 1)

  const foundGenerationAppConfigs = generationsConfigs[0]
  assert.strictEqual(foundGenerationAppConfigs.generationId, generation.id)
  assert.strictEqual(foundGenerationAppConfigs.configId, foundAppConfig.id)

  assert.strictEqual(activities.length, 2)

  const createAppActivity = activities[0]
  assert.strictEqual(createAppActivity.type, 'APPLICATION_CREATE')
  assert.strictEqual(createAppActivity.applicationId, application.id)
  assert.strictEqual(createAppActivity.targetId, application.id)
  assert.strictEqual(createAppActivity.success, true)
  assert.deepStrictEqual(createAppActivity.data, { applicationName })

  const deployAppActivity = activities[1]
  assert.strictEqual(deployAppActivity.type, 'APPLICATION_DEPLOY')
  assert.strictEqual(deployAppActivity.applicationId, application.id)
  assert.strictEqual(deployAppActivity.targetId, application.id)
  assert.strictEqual(deployAppActivity.success, true)
  assert.deepStrictEqual(deployAppActivity.data, { applicationName, imageId })

  assert.strictEqual(controllers.length, 1)

  const controller = controllers[0]
  assert.strictEqual(controller.applicationId, application.id)
  assert.strictEqual(controller.deploymentId, deployment.id)
  assert.strictEqual(controller.namespace, 'platformatic')
  assert.strictEqual(controller.machineId, machineId)

  assert.strictEqual(iccUpdates.length, 2)

  assert.strictEqual(machineLabelsCalls.length, 1)

  const machineLabelsCall1 = machineLabelsCalls[0]
  assert.strictEqual(machineLabelsCall1.machineId, machineId)
  assert.deepStrictEqual(machineLabelsCall1.labels, {
    'platformatic.dev/monitor': 'prometheus',
    'platformatic.dev/application-id': application.id,
    'platformatic.dev/deployment-id': deployment.id
  })

  const createdDeploymentUpdate = iccUpdates[0]
  assert.deepStrictEqual(createdDeploymentUpdate, {
    topic: 'ui-updates/applications',
    type: 'deployment-created',
    data: {
      deploymentId: deployment.id,
      applicationId: application.id
    }
  })

  const createdAppUpdate = iccUpdates[1]
  assert.deepStrictEqual(createdAppUpdate, {
    topic: 'ui-updates/applications',
    type: 'application-created',
    data: {
      applicationId,
      applicationName: application.name
    }
  })

  assert.strictEqual(complianceRules.length, 1)

  const complianceRule = complianceRules[0]
  assert.strictEqual(complianceRule.ruleName, 'outdated-npm-deps')
  assert.deepStrictEqual(complianceRule.rule, {
    name: 'outdated-npm-deps',
    description: 'Outdated NPM Dependencies',
    label: 'Outdated NPM Dependencies',
    applicationId,
    config: {}
  })
})

test('should save a new app instance with the same image', async (t) => {
  const applicationName = 'test-app'
  const machineId = 'test-pod-3'
  const imageId = 'test-image-1'

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })
  await startMetrics(t)
  await startScaler(t)
  await startMachinist(t, {
    getMachineDetails: (machineId) => ({ image: imageId })
  })

  let interceptorConfig = null
  await startTrafficInspector(t, {
    getInterceptorConfigs: () => {
      const configs = []
      if (interceptorConfig) {
        configs.push(interceptorConfig)
      }
      return configs
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'true',
    PLT_SCALER_ALGORITHM_VERSION: 'v2'
  })

  const {
    generation: generation1,
    application: application1,
    deployment: deployment1
  } = await controlPlane.testApi.saveInstance(
    applicationName,
    imageId,
    'test-pod-1'
  )

  const {
    generation: generation2,
    application: application2,
    deployment: deployment2
  } = await controlPlane.testApi.saveInstance(
    'test-app-2',
    'test-image-2',
    'test-pod-2'
  )

  interceptorConfig = {
    applicationId: application1.id,
    applied: true,
    config: {
      rules: [{
        routeToMatch: 'http://testcom/products/:id',
        headers: {
          'cache-control': 'public, max-age=60'
        }
      }]
    }
  }

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName,
    config,
    scaler,
    enableOpenTelemetry,
    enableSlicerInterceptor,
    enableTrafficInterceptor
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, applicationName)
  assert.strictEqual(enableOpenTelemetry, true)
  assert.strictEqual(enableSlicerInterceptor, true)
  assert.strictEqual(enableTrafficInterceptor, true)

  const { resources, httpCacheConfig } = config
  assert.strictEqual(resources.threads, 1)
  assert.strictEqual(resources.heap, 1024)
  assert.deepStrictEqual(resources.services, [])
  assert.deepStrictEqual(httpCacheConfig, interceptorConfig.config)

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, 2)

  const foundGeneration1 = generations.find(g => g.version === 1)
  assert.strictEqual(foundGeneration1.id, generation1.id)
  assert.strictEqual(foundGeneration1.version, 1)

  const foundGeneration2 = generations.find(g => g.version === 2)
  assert.strictEqual(foundGeneration2.id, generation2.id)
  assert.strictEqual(foundGeneration2.version, 2)

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 2)

  assert.strictEqual(applicationId, application1.id)

  const applicationStates = await entities.applicationState.find()
  assert.strictEqual(applicationStates.length, 0)

  const deployments = await entities.deployment.find()
  assert.strictEqual(deployments.length, 2)

  {
    const generation1Deployments = await controlPlane.getGenerationDeployments(
      generation1.id
    )
    assert.strictEqual(generation1Deployments.length, 1)

    const generation1Deployment1 = generation1Deployments[0]
    assert.strictEqual(generation1Deployment1.id, deployment1.id)
  }

  {
    const generation2Deployments = await controlPlane.getGenerationDeployments(
      generation2.id
    )
    assert.strictEqual(generation2Deployments.length, 2)

    const generation2Deployment1 = generation2Deployments.find(
      (d) => d.id === deployment1.id
    )
    const generation2Deployment2 = generation2Deployments.find(
      (d) => d.id === deployment2.id
    )
    assert.strictEqual(generation2Deployment1.id, deployment1.id)
    assert.strictEqual(generation2Deployment2.id, deployment2.id)
  }

  const instances = await entities.instance.find()
  assert.strictEqual(instances.length, 3)

  const instance3 = instances.find((i) => i.machineId === machineId)
  assert.strictEqual(instance3.applicationId, application1.id)
  assert.strictEqual(instance3.deploymentId, deployment1.id)
  assert.strictEqual(instance3.machineId, machineId)
  assert.strictEqual(instance3.status, 'starting')

  const foundAppConfigs = await entities.applicationsConfig.find()
  assert.strictEqual(foundAppConfigs.length, 2)

  const foundAppConfig1 = foundAppConfigs.find(
    s => s.applicationId === application1.id
  )
  assert.strictEqual(foundAppConfig1.applicationId, application1.id)
  assert.strictEqual(foundAppConfig1.version, 1)
  assert.deepStrictEqual(foundAppConfig1.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  const foundAppConfig2 = foundAppConfigs.find(
    s => s.applicationId === application2.id
  )
  assert.strictEqual(foundAppConfig2.applicationId, application2.id)
  assert.strictEqual(foundAppConfig2.version, 1)
  assert.deepStrictEqual(foundAppConfig2.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  const generationsAppConfigs = await entities.generationsApplicationsConfig.find()
  assert.strictEqual(generationsAppConfigs.length, 3)

  const generation1Configs = await controlPlane.getGenerationApplicationsConfigs(
    generation1.id
  )
  assert.strictEqual(generation1Configs.length, 1)

  const generation2Configs = await controlPlane.getGenerationApplicationsConfigs(
    generation2.id
  )
  assert.strictEqual(generation2Configs.length, 2)

  assert.strictEqual(activities.length, 0)

  assert.deepStrictEqual(scaler, { version: 'v2' })
})

test('should detect the same machine with the same image', async (t) => {
  const applicationName = 'test-app-1'
  const machineId = 'test-pod-1'
  const imageId = 'test-image-1'

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })
  await startMetrics(t)
  await startScaler(t)
  await startMachinist(t, {
    getMachineDetails: (machineId) => ({ image: imageId })
  })

  const controlPlane = await startControlPlane(t)

  const {
    generation: generation1,
    application: application1,
    deployment: deployment1,
    instance: instance1
  } = await controlPlane.testApi.saveInstance(
    applicationName,
    imageId,
    machineId
  )

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationId, applicationName: responseApplicationName, config } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, applicationName)

  const { resources } = config
  assert.strictEqual(resources.threads, 1)
  assert.strictEqual(resources.heap, 1024)
  assert.deepStrictEqual(resources.services, [])

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, 1)

  const foundGeneration1 = generations.find(g => g.version === 1)
  assert.strictEqual(foundGeneration1.id, generation1.id)
  assert.strictEqual(foundGeneration1.version, 1)

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)
  assert.strictEqual(applicationId, application1.id)

  const applicationStates = await entities.applicationState.find()
  assert.strictEqual(applicationStates.length, 0)

  const deployments = await entities.deployment.find()
  assert.strictEqual(deployments.length, 1)

  const foundDeployment1 = deployments[0]
  assert.strictEqual(foundDeployment1.id, deployment1.id)
  assert.strictEqual(foundDeployment1.applicationId, application1.id)
  assert.strictEqual(foundDeployment1.namespace, 'platformatic')
  assert.strictEqual(foundDeployment1.imageId, imageId)
  assert.strictEqual(foundDeployment1.status, 'starting')

  const instances = await entities.instance.find()
  assert.strictEqual(instances.length, 1)

  const foundInstance = instances[0]
  assert.strictEqual(foundInstance.id, instance1.id)
  assert.strictEqual(foundInstance.applicationId, application1.id)
  assert.strictEqual(foundInstance.deploymentId, deployment1.id)
  assert.strictEqual(foundInstance.machineId, machineId)
  assert.strictEqual(foundInstance.status, 'starting')

  const foundAppConfigs = await entities.applicationsConfig.find()
  assert.strictEqual(foundAppConfigs.length, 1)

  const foundAppConfig1 = foundAppConfigs.find(
    s => s.applicationId === application1.id
  )
  assert.strictEqual(foundAppConfig1.applicationId, application1.id)
  assert.strictEqual(foundAppConfig1.version, 1)
  assert.deepStrictEqual(foundAppConfig1.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  const generationsDeployments = await entities.generationsDeployment.find()
  assert.strictEqual(generationsDeployments.length, 1)

  const generationsAppConfigs = await entities.generationsApplicationsConfig.find()
  assert.strictEqual(generationsAppConfigs.length, 1)

  assert.strictEqual(activities.length, 0)
})

test('should save an app instance with a different image', async (t) => {
  const applicationName = 'test-app-1'
  const imageId = 'test-image-3'
  const machineId = 'test-pod-3'

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })
  await startMetrics(t)
  await startScaler(t)
  await startMachinist(t, {
    getMachineDetails: () => ({ image: imageId })
  })

  const controlPlane = await startControlPlane(t)

  const { application: application1 } = await controlPlane.testApi.saveInstance(
    applicationName,
    'test-image-1',
    'test-pod-1'
  )
  const { application: application2 } = await controlPlane.testApi.saveInstance(
    'test-app-2',
    'test-image-2',
    'test-pod-2'
  )

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationId, applicationName: responseApplicationName, config } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, applicationName)

  const { resources } = config
  assert.strictEqual(resources.threads, 1)
  assert.strictEqual(resources.heap, 1024)
  assert.deepStrictEqual(resources.services, [])

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, 3)

  const generation3 = generations.find(g => g.version === 3)
  assert.ok(generation3, 'Generation 3 not found')

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 2)
  assert.strictEqual(applicationId, application1.id)

  const applicationStates = await entities.applicationState.find()
  assert.strictEqual(applicationStates.length, 0)

  const deployments = await entities.deployment.find()
  assert.strictEqual(deployments.length, 3)

  const generation3Deployments = await controlPlane.getGenerationDeployments(
    generation3.id
  )
  assert.strictEqual(generation3Deployments.length, 2)

  const deployment3 = generation3Deployments.find(
    (d) => d.applicationId === application1.id
  )
  assert.strictEqual(deployment3.applicationId, application1.id)
  assert.strictEqual(deployment3.applicationStateId, null)
  assert.strictEqual(deployment3.namespace, 'platformatic')
  assert.strictEqual(deployment3.imageId, imageId)
  assert.strictEqual(deployment3.status, 'starting')

  const instances = await entities.instance.find()
  assert.strictEqual(instances.length, 3)

  const instance3 = instances.find(
    (i) => i.deploymentId === deployment3.id
  )
  assert.strictEqual(instance3.applicationId, application1.id)
  assert.strictEqual(instance3.deploymentId, deployment3.id)
  assert.strictEqual(instance3.namespace, 'platformatic')
  assert.strictEqual(instance3.machineId, machineId)
  assert.strictEqual(instance3.status, 'starting')

  const foundAppConfigs = await entities.applicationsConfig.find()
  assert.strictEqual(foundAppConfigs.length, 2)

  const generation3Configs = await controlPlane.getGenerationApplicationsConfigs(
    generation3.id
  )
  assert.strictEqual(generation3Configs.length, 2)

  const generation3AppConfig1 = generation3Configs.find(
    (r) => r.applicationId === application1.id
  )
  assert.strictEqual(generation3AppConfig1.applicationId, application1.id)
  assert.strictEqual(generation3AppConfig1.version, 1)
  assert.deepStrictEqual(generation3AppConfig1.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  const generation3AppConfig2 = generation3Configs.find(
    (r) => r.applicationId === application2.id
  )
  assert.strictEqual(generation3AppConfig2.applicationId, application2.id)
  assert.strictEqual(generation3AppConfig2.version, 1)
  assert.deepStrictEqual(generation3AppConfig2.resources, {
    threads: 1,
    heap: 1024,
    services: []
  })

  assert.strictEqual(activities.length, 1)

  const deployAppActivity = activities[0]
  assert.strictEqual(deployAppActivity.type, 'APPLICATION_DEPLOY')
  assert.strictEqual(deployAppActivity.applicationId, application1.id)
  assert.strictEqual(deployAppActivity.targetId, application1.id)
  assert.strictEqual(deployAppActivity.success, true)
  assert.deepStrictEqual(deployAppActivity.data, { applicationName, imageId })
})

test('should save an instance of a new application without httpCache', async (t) => {
  const applicationName = 'test-app'
  const machineId = randomUUID()
  const imageId = randomUUID()

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })

  const complianceRules = []
  await startCompliance(t, {
    saveRule: (ruleName, rule) => {
      complianceRules.push({ ruleName, rule })
    }
  })

  await startMetrics(t)

  const controllers = []
  await startScaler(t, {
    saveMachineController: (controller) => {
      controllers.push(controller)
    }
  })

  const iccUpdates = []
  await startMainService(t, {
    saveIccUpdate: (update) => {
      iccUpdates.push(update)
    }
  })

  const machineLabelsCalls = []
  await startMachinist(t, {
    getMachineDetails: () => ({ image: imageId }),
    setMachineLabels: (machineId, labels) => {
      machineLabelsCalls.push({ machineId, labels })
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE: false
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const { httpCache } = JSON.parse(body)
  assert.strictEqual(httpCache.clientOpts, null)
})

test('should save a lot of simultaneous instances of different applications', async (t) => {
  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })
  await startMetrics(t)
  await startMainService(t)
  await startCompliance(t)

  const controllers = []
  await startScaler(t, {
    saveMachineController: (instance) => {
      controllers.push(instance)
    }
  })

  const APPS_COUNT = 10
  const APP_PODS_COUNT = 10

  const controlPlane = await startControlPlane(t)

  const params = []
  const applicationNames = []
  const imageIds = []

  for (let i = 0; i < APPS_COUNT; i++) {
    const applicationName = `test-app-${i}`
    const imageId = `test-image-${i}`

    applicationNames.push(applicationName)
    imageIds.push(imageId)

    for (let j = 0; j < APP_PODS_COUNT; j++) {
      const machineId = `test-pod-${i}-${j}`
      params.push({ applicationName, imageId, machineId })
    }
  }

  await startMachinist(t, {
    getMachineDetails: (machineId) => {
      const { imageId } = params.find(p => p.machineId === machineId)
      return { image: imageId }
    }
  })

  // Sort params in a random order
  params.sort(() => Math.random() - 0.5)

  const cacheUsernames = new Set()
  const cachePasswords = new Set()

  const saveInstance = async (params) => {
    const { statusCode, body } = await controlPlane.inject({
      method: 'POST',
      url: `/pods/${params.machineId}/instance`,
      headers: {
        'content-type': 'application/json',
        ...generateMachineHeaders(params.machineId)
      },
      body: { applicationName: params.applicationName }
    })
    assert.strictEqual(statusCode, 200, body)

    const { httpCache } = JSON.parse(body)
    const { username, password } = httpCache.clientOpts

    assert.ok(username)
    assert.ok(password)

    cacheUsernames.add(username)
    cachePasswords.add(password)
  }

  const results = await Promise.allSettled(params.map(saveInstance))
  for (const result of results) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, APPS_COUNT)

  const lastGeneration = generations.sort((a, b) => b.createdAt - a.createdAt)[0]
  assert.strictEqual(lastGeneration.version, APPS_COUNT)

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, APPS_COUNT)

  const applicationStates = await entities.applicationState.find()
  assert.strictEqual(applicationStates.length, 0)

  const deployments = await entities.deployment.find()
  assert.strictEqual(deployments.length, APPS_COUNT)

  const instances = await entities.instance.find()
  assert.strictEqual(instances.length, params.length)

  const valkeyUsers = await entities.valkeyUser.find()
  assert.strictEqual(valkeyUsers.length, APPS_COUNT)

  const configs = await entities.applicationsConfig.find()
  assert.strictEqual(configs.length, APPS_COUNT)

  assert.strictEqual(controllers.length, APPS_COUNT)
  assert.strictEqual(activities.length, APPS_COUNT * 2)
  assert.strictEqual(cacheUsernames.size, APPS_COUNT)
  assert.strictEqual(cachePasswords.size, APPS_COUNT)

  for (let i = 0; i < APPS_COUNT; i++) {
    const applicationName = applicationNames[i]
    const imageId = imageIds[i]

    const application = applications.find(a => a.name === applicationName)
    assert.ok(application, `Application ${applicationName} not found`)

    const applicationDeployments = deployments.filter(
      (d) => d.applicationId === application.id
    )
    assert.strictEqual(applicationDeployments.length, 1)

    const applicationConfigs = configs.filter(
      (s) => s.applicationId === application.id
    )
    assert.strictEqual(applicationConfigs.length, 1)

    const deployment = applicationDeployments[0]
    assert.strictEqual(deployment.applicationId, application.id)
    assert.strictEqual(deployment.applicationStateId, null)
    assert.strictEqual(deployment.status, 'starting')
    assert.strictEqual(deployment.namespace, 'platformatic')
    assert.strictEqual(deployment.imageId, imageId)

    const applicationPods = instances.filter(
      (i) => i.applicationId === application.id
    )
    assert.strictEqual(applicationPods.length, APP_PODS_COUNT)

    for (const instance of applicationPods) {
      assert.strictEqual(instance.applicationId, application.id)
      assert.strictEqual(instance.deploymentId, deployment.id)
      assert.strictEqual(instance.status, 'starting')
      assert.ok(instance.machineId)
    }

    const applicationActivities = activities.filter(
      (a) => a.applicationId === application.id
    )
    assert.strictEqual(applicationActivities.length, 2)

    const createAppActivity = applicationActivities[0]
    assert.strictEqual(createAppActivity.type, 'APPLICATION_CREATE')
    assert.strictEqual(createAppActivity.applicationId, application.id)
    assert.strictEqual(createAppActivity.targetId, application.id)
    assert.strictEqual(createAppActivity.success, true)
    assert.deepStrictEqual(createAppActivity.data, { applicationName })

    const deployAppActivity = applicationActivities[1]
    assert.strictEqual(deployAppActivity.type, 'APPLICATION_DEPLOY')
    assert.strictEqual(deployAppActivity.applicationId, application.id)
    assert.strictEqual(deployAppActivity.targetId, application.id)
    assert.strictEqual(deployAppActivity.success, true)
    assert.deepStrictEqual(deployAppActivity.data, { applicationName, imageId })
  }

  let prevGenerationDeployments = []
  let prevGenerationAppConfigs = []

  for (let version = 1; version <= APPS_COUNT; version++) {
    const generation = generations.find(g => g.version === version)

    const generationDeployments = await controlPlane.getGenerationDeployments(
      generation.id
    )
    const generationAppConfigs = await controlPlane.getGenerationApplicationsConfigs(
      generation.id
    )

    assert.strictEqual(
      generationDeployments.length,
      version,
      `Generation ${version} should have ${version} deployments`
    )

    assert.strictEqual(
      generationAppConfigs.length,
      version,
      `Generation ${version} should have ${version} configs`
    )

    assert.ok(generationDeployments.length === prevGenerationDeployments.length + 1)
    assert.ok(generationAppConfigs.length === prevGenerationAppConfigs.length + 1)

    for (const deployment of prevGenerationDeployments) {
      const copiedDeployment = generationDeployments.find(
        (d) => d.id === deployment.id
      )
      assert.ok(copiedDeployment, `Deployment ${deployment.id} not found`)
    }

    for (const config of prevGenerationAppConfigs) {
      const copiedConfig = generationAppConfigs.find(
        (r) => r.id === config.id
      )
      assert.ok(copiedConfig, `Config ${config.id} not found`)
    }

    prevGenerationAppConfigs = generationAppConfigs
    prevGenerationDeployments = generationDeployments
  }
})

test('should throw 401 if machine context headers are missing', async (t) => {
  const applicationName = 'test-app'
  const machineId = randomUUID()

  const controlPlane = await startControlPlane(t)

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json'
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 401, body)

  const error = JSON.parse(body)
  assert.deepStrictEqual(error, {
    statusCode: 401,
    code: 'PLT_CONTROL_PLANE_MISSING_MACHINE_AUTH_CONTEXT',
    error: 'Unauthorized',
    message: `Missing machine auth context for machine "${machineId}"`
  })
})

test('should throw 401 if machineId param does not match with the authenticated machineId', async (t) => {
  const applicationName = 'test-app'
  const machineId = randomUUID()
  const jwtMachineId = randomUUID()

  const controlPlane = await startControlPlane(t)

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(jwtMachineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 401, body)

  const error = JSON.parse(body)
  assert.deepStrictEqual(error, {
    statusCode: 401,
    code: 'PLT_CONTROL_PLANE_MACHINE_ID_NOT_AUTHORIZED',
    error: 'Unauthorized',
    message: `Request machine id "${machineId}" does not match the authenticated machine id "${jwtMachineId}"`
  })
})

test('should get applicationName from controller name when missing from request body', async (t) => {
  const controllerName = 'test-app-k8s-abc123def'
  const machineId = randomUUID()
  const imageId = randomUUID()

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })

  const complianceRules = []
  await startCompliance(t, {
    saveRule: (ruleName, rule) => {
      complianceRules.push({ ruleName, rule })
    }
  })

  await startMetrics(t)

  const controllers = []
  await startScaler(t, {
    saveMachineController: (controller) => {
      controllers.push(controller)
    }
  })

  const iccUpdates = []
  await startMainService(t, {
    saveIccUpdate: (update) => {
      iccUpdates.push(update)
    }
  })

  const machineLabelsCalls = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: controllerName
      }
    }),
    setMachineLabels: (machineId, labels) => {
      machineLabelsCalls.push({ machineId, labels })
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName,
    config,
    httpCache,
    iccServices,
    enableOpenTelemetry,
    enableSlicerInterceptor,
    enableTrafficInterceptor
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, controllerName)
  assert.strictEqual(enableOpenTelemetry, false)
  assert.strictEqual(enableSlicerInterceptor, false)
  assert.strictEqual(enableTrafficInterceptor, false)

  const { resources, httpCacheConfig } = config
  assert.strictEqual(resources.threads, 1)
  assert.strictEqual(resources.heap, 1024)
  assert.deepStrictEqual(resources.services, [])
  assert.strictEqual(httpCacheConfig, null)

  assert.strictEqual(httpCache.clientOpts.host, 'localhost')
  assert.strictEqual(httpCache.clientOpts.port, 6342)
  assert.strictEqual(
    httpCache.clientOpts.username,
    `plt-application-${applicationId}`
  )
  assert.strictEqual(
    httpCache.clientOpts.keyPrefix,
    `${applicationId}:`
  )
  assert.ok(httpCache.clientOpts.password)

  assert.deepStrictEqual(Object.keys(iccServices).sort(), [
    'activities',
    'compliance',
    'cron',
    'metrics',
    'riskEngine',
    'riskManager',
    'riskService',
    'scaler',
    'trafficante', // v2 default
    'userManager'
  ])

  const { entities } = controlPlane.platformatic

  const generations = await entities.generation.find()
  assert.strictEqual(generations.length, 1)

  const generation = generations[0]
  assert.strictEqual(generation.version, 1)

  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)

  const application = applications[0]
  assert.strictEqual(application.name, controllerName)
  assert.strictEqual(application.id, applicationId)
})

test('should throw ApplicationNameNotFound when applicationName is missing from both body and controller', async (t) => {
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: null // No controller
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 400, body)

  const error = JSON.parse(body)
  assert.deepStrictEqual(error, {
    statusCode: 400,
    code: 'PLT_CONTROL_PLANE_APPLICATION_NAME_NOT_FOUND',
    error: 'Bad Request',
    message: `Application name not found for machine "${machineId}"`
  })
})

test('should prefer applicationName from body over controller name', async (t) => {
  const bodyApplicationName = 'test-app-body'
  const controllerName = 'test-app-k8s-xyz789abc'
  const machineId = randomUUID()
  const imageId = randomUUID()

  const activities = []
  await startActivities(t, {
    saveEvent: (activity) => activities.push(activity)
  })

  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: controllerName
      }
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName: bodyApplicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, bodyApplicationName)

  const { entities } = controlPlane.platformatic
  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)

  const application = applications[0]
  assert.strictEqual(application.name, bodyApplicationName)
  assert.strictEqual(application.id, applicationId)
})

test('should throw ApplicationNameNotFound when controller name is undefined', async (t) => {
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: undefined // No name
      }
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 400, body)

  const error = JSON.parse(body)
  assert.deepStrictEqual(error, {
    statusCode: 400,
    code: 'PLT_CONTROL_PLANE_APPLICATION_NAME_NOT_FOUND',
    error: 'Bad Request',
    message: `Application name not found for machine "${machineId}"`
  })
})

test('should create HTTPRoute with default rule only for first version', async (t) => {
  const applicationName = 'test-app-skew'
  const machineId = randomUUID()
  const imageId = randomUUID()
  const appLabel = 'my-versioned-app'
  const versionLabel = 'v1.2.3'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const servicesByLabelsRequests = []
  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': versionLabel
      },
      controller: {
        name: 'my-versioned-app-v1.2.3'
      }
    }),
    listGateways: () => [{
      metadata: {
        name: 'platform-gateway',
        namespace: 'platformatic'
      },
      spec: {
        gatewayClassName: 'eg',
        listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }]
      }
    }],
    getServicesByLabels: (namespace, labels) => {
      servicesByLabelsRequests.push({ namespace, labels })
      return [{ name: 'my-versioned-app-v1.2.3', labels: {}, ports: [{ port: 3042 }] }]
    },
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    // Cookie mode explicitly: the assertions below count cookie pinning rules.
    // Without this they silently track PLT_SKEW_DEFAULT_ROUTING_MODE, whose default is
    // query -- where an unbaked version gets no pinning rule and the counts differ.
    PLT_SKEW_DEFAULT_ROUTING_MODE: 'cookie'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationName: responseApplicationName } = JSON.parse(body)
  // Versioned pods use appLabel as the ICC application name
  assert.strictEqual(responseApplicationName, appLabel)

  assert.strictEqual(servicesByLabelsRequests.length, 1)
  assert.deepStrictEqual(servicesByLabelsRequests[0].labels, {
    'app.kubernetes.io/name': appLabel,
    'plt.dev/version': versionLabel
  })

  // First version: HTTPRoute created with only the default rule
  assert.strictEqual(appliedHTTPRoutes.length, 1)
  const { namespace: routeNs, httpRoute } = appliedHTTPRoutes[0]
  assert.strictEqual(routeNs, 'platformatic')
  assert.strictEqual(httpRoute.metadata.name, 'my-versioned-app')
  assert.strictEqual(httpRoute.spec.rules.length, 1)

  // Default rule with path prefix, no draining rules
  const defaultRule = httpRoute.spec.rules[0]
  assert.deepStrictEqual(defaultRule.matches, [{
    path: { type: 'PathPrefix', value: '/my-versioned-app' }
  }])
  assert.strictEqual(defaultRule.backendRefs[0].name, 'my-versioned-app-v1.2.3')
  assert.strictEqual(defaultRule.backendRefs[0].port, 3042)
  assert.strictEqual(defaultRule.filters[0].type, 'URLRewrite')
  assert.ok(defaultRule.filters[1].responseHeaderModifier.add[0].value.includes('__plt_dpl=v1.2.3'))

  // No hostnames (no plt.dev/hostname label)
  assert.strictEqual(httpRoute.spec.hostnames, undefined)

  assert.deepStrictEqual(httpRoute.spec.parentRefs, [{
    kind: 'Gateway',
    name: 'platform-gateway',
    namespace: 'platformatic'
  }])

  // Verify version was saved in the registry
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].versionLabel, versionLabel)
  assert.strictEqual(versions[0].pathPrefix, '/my-versioned-app')
  assert.strictEqual(versions[0].hostname, null)
})

test('should create HTTPRoute when second version is detected', async (t) => {
  const applicationName = 'test-app-skew-v2'
  const appLabel = 'my-versioned-app-2'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let currentMachineDetails = null
  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => currentMachineDetails,
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => {
      const version = labels['plt.dev/version']
      return [{ name: `${appLabel}-${version}`, labels: {}, ports: [{ port: 3042 }] }]
    },
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    // Cookie mode explicitly: the assertions below count cookie pinning rules.
    // Without this they silently track PLT_SKEW_DEFAULT_ROUTING_MODE, whose default is
    // query -- where an unbaked version gets no pinning rule and the counts differ.
    PLT_SKEW_DEFAULT_ROUTING_MODE: 'cookie'
  })

  // First version — HTTPRoute with default rule only
  const machineId1 = randomUUID()
  const imageId1 = randomUUID()
  currentMachineDetails = {
    image: imageId1,
    labels: {
      'app.kubernetes.io/name': appLabel,
      'plt.dev/version': 'v1.0.0'
    },
    controller: { name: `${appLabel}-v1.0.0` }
  }

  const res1 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId1}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId1)
    },
    body: { applicationName }
  })
  assert.strictEqual(res1.statusCode, 200, res1.body)
  assert.strictEqual(appliedHTTPRoutes.length, 1)
  assert.strictEqual(appliedHTTPRoutes[0].httpRoute.spec.rules.length, 1)

  // Second version — HTTPRoute updated with both versions
  const machineId2 = randomUUID()
  const imageId2 = randomUUID()
  currentMachineDetails = {
    image: imageId2,
    labels: {
      'app.kubernetes.io/name': appLabel,
      'plt.dev/version': 'v2.0.0'
    },
    controller: { name: `${appLabel}-v2.0.0` }
  }

  const res2 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId2}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId2)
    },
    body: { applicationName }
  })
  assert.strictEqual(res2.statusCode, 200, res2.body)

  assert.strictEqual(appliedHTTPRoutes.length, 2)
  const { httpRoute } = appliedHTTPRoutes[1]
  assert.strictEqual(httpRoute.metadata.name, appLabel)

  // 2 rules for draining v1 (cookie + header) + 1 default for v2
  assert.strictEqual(httpRoute.spec.rules.length, 3)

  // Path prefix on all rules — derived from appLabel
  for (const rule of httpRoute.spec.rules) {
    assert.deepStrictEqual(rule.matches[0].path, { type: 'PathPrefix', value: `/${appLabel}` })
  }

  // No hostname label → hostnames absent
  assert.strictEqual(httpRoute.spec.hostnames, undefined)

  // Default rule routes to production (v2)
  const defaultRule = httpRoute.spec.rules[2]
  assert.strictEqual(defaultRule.backendRefs[0].name, `${appLabel}-v2.0.0`)

  // Draining rule routes to v1
  assert.strictEqual(httpRoute.spec.rules[0].backendRefs[0].name, `${appLabel}-v1.0.0`)
})

test('should use plt.dev/hostname and plt.dev/path labels when present', async (t) => {
  const applicationName = 'test-app-skew-labels'
  const appLabel = 'my-labeled-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let currentMachineDetails = null
  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => currentMachineDetails,
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => {
      const version = labels['plt.dev/version']
      return [{ name: `${appLabel}-${version}`, labels: {}, ports: [{ port: 3042 }] }]
    },
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const labelsBase = {
    'app.kubernetes.io/name': appLabel,
    'plt.dev/hostname': 'myapp.example.com',
    'plt.dev/path': '/api/leads'
  }

  // First version
  const machineId1 = randomUUID()
  currentMachineDetails = {
    image: randomUUID(),
    labels: { ...labelsBase, 'plt.dev/version': 'v1.0.0' },
    controller: { name: `${appLabel}-v1.0.0` }
  }

  const res1 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId1}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId1) },
    body: { applicationName }
  })
  assert.strictEqual(res1.statusCode, 200, res1.body)

  // Verify first version saved with correct pathPrefix and hostname
  const { entities } = controlPlane.platformatic
  const versionsAfterFirst = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versionsAfterFirst.length, 1)
  assert.strictEqual(versionsAfterFirst[0].pathPrefix, '/api/leads')
  assert.strictEqual(versionsAfterFirst[0].hostname, 'myapp.example.com')

  // Second version — triggers HTTPRoute
  const machineId2 = randomUUID()
  currentMachineDetails = {
    image: randomUUID(),
    labels: { ...labelsBase, 'plt.dev/version': 'v2.0.0' },
    controller: { name: `${appLabel}-v2.0.0` }
  }

  const res2 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId2}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId2) },
    body: { applicationName }
  })
  assert.strictEqual(res2.statusCode, 200, res2.body)

  // 2 HTTPRoutes applied: first version (default only) + second version (with draining)
  assert.strictEqual(appliedHTTPRoutes.length, 2)
  const { httpRoute } = appliedHTTPRoutes[1]

  // Hostname is set
  assert.deepStrictEqual(httpRoute.spec.hostnames, ['myapp.example.com'])

  // Custom path prefix on all rules
  for (const rule of httpRoute.spec.rules) {
    assert.deepStrictEqual(rule.matches[0].path, { type: 'PathPrefix', value: '/api/leads' })
  }
})

test('should use custom path prefix without hostname when only plt.dev/path is set', async (t) => {
  const applicationName = 'test-app-path-only'
  const appLabel = 'path-only-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: randomUUID(),
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': 'v1.0.0',
        'plt.dev/path': '/api/leads'
      },
      controller: { name: `${appLabel}-v1.0.0` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => [{ name: `${appLabel}-v1.0.0`, labels: {}, ports: [{ port: 3042 }] }],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const machineId = randomUUID()
  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
    body: { applicationName }
  })
  assert.strictEqual(statusCode, 200, body)

  assert.strictEqual(appliedHTTPRoutes.length, 1)
  const { httpRoute } = appliedHTTPRoutes[0]

  // Custom path prefix used
  assert.deepStrictEqual(httpRoute.spec.rules[0].matches[0].path, { type: 'PathPrefix', value: '/api/leads' })

  // No hostname — hostnames field absent
  assert.strictEqual(httpRoute.spec.hostnames, undefined)

  // Verify DB
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions[0].pathPrefix, '/api/leads')
  assert.strictEqual(versions[0].hostname, null)
})

test('should default pathPrefix to / when only plt.dev/hostname is set', async (t) => {
  const applicationName = 'test-app-hostname-only'
  const appLabel = 'hostname-only-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: randomUUID(),
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': 'v1.0.0',
        'plt.dev/hostname': 'myapp.example.com'
      },
      controller: { name: `${appLabel}-v1.0.0` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => [{ name: `${appLabel}-v1.0.0`, labels: {}, ports: [{ port: 3042 }] }],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const machineId = randomUUID()
  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
    body: { applicationName }
  })
  assert.strictEqual(statusCode, 200, body)

  assert.strictEqual(appliedHTTPRoutes.length, 1)
  const { httpRoute } = appliedHTTPRoutes[0]

  // When hostname is set without explicit path, default to /
  assert.deepStrictEqual(httpRoute.spec.rules[0].matches[0].path, { type: 'PathPrefix', value: '/' })

  // Hostname is set
  assert.deepStrictEqual(httpRoute.spec.hostnames, ['myapp.example.com'])

  // Verify DB
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions[0].pathPrefix, '/')
  assert.strictEqual(versions[0].hostname, 'myapp.example.com')
})

test('should handle duplicate machine registration for the same version', async (t) => {
  const applicationName = 'test-app-dup-version'
  const appLabel = 'dup-version-app'
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': 'v1.0.0'
      },
      controller: { name: `${appLabel}-v1.0.0` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => [{ name: `${appLabel}-v1.0.0`, labels: {}, ports: [{ port: 3042 }] }],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  // First pod of v1.0.0
  const machineId1 = randomUUID()
  const res1 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId1}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId1) },
    body: { applicationName }
  })
  assert.strictEqual(res1.statusCode, 200, res1.body)

  // Second pod of the same v1.0.0
  const machineId2 = randomUUID()
  const res2 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId2}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId2) },
    body: { applicationName }
  })
  assert.strictEqual(res2.statusCode, 200, res2.body)

  // Only one version in the registry (UNIQUE constraint)
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].versionLabel, 'v1.0.0')

  // HTTPRoute applied twice but both with just the default rule (no draining)
  assert.strictEqual(appliedHTTPRoutes.length, 2)
  assert.strictEqual(appliedHTTPRoutes[0].httpRoute.spec.rules.length, 1)
  assert.strictEqual(appliedHTTPRoutes[1].httpRoute.spec.rules.length, 1)
})

test('should run version detection even when skew protection is disabled', async (t) => {
  const applicationName = 'test-app-no-skew'
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const servicesByLabelsRequests = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': 'my-app',
        'plt.dev/version': 'v1.0.0'
      },
      controller: {
        name: 'my-app-v1.0.0'
      }
    }),
    getServicesByLabels: (namespace, labels) => {
      servicesByLabelsRequests.push({ namespace, labels })
      return []
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)
  // Version detection now runs regardless of skew (versions are recorded even
  // without routing), so the service lookup happens with skew off too.
  assert.strictEqual(servicesByLabelsRequests.length, 1)
  // ICC returns the resolved version so the pod (Platformatic World) stamps queue
  // messages without reading the cluster itself.
  assert.strictEqual(JSON.parse(body).deploymentVersion, 'v1.0.0')
})

test('should handle missing version labels gracefully when skew protection is enabled', async (t) => {
  const applicationName = 'test-app-no-labels'
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const servicesByLabelsRequests = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId
      // No labels
    }),
    getServicesByLabels: (namespace, labels) => {
      servicesByLabelsRequests.push({ namespace, labels })
      return []
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200, body)
  // Should not call getServicesByLabels when labels are missing
  assert.strictEqual(servicesByLabelsRequests.length, 0)
})

test('should throw ApplicationNameNotFound when controller name is empty string', async (t) => {
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: '' // Empty name
      }
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 400, body)

  const error = JSON.parse(body)
  // Under skew protection, which the tests above leave enabled in the environment, a refusal also tells the pod to
  // start its Durable Objects staged: see the test of the explicit versions
  delete error.context
  delete error.durableObjects
  assert.deepStrictEqual(error, {
    statusCode: 400,
    code: 'PLT_CONTROL_PLANE_APPLICATION_NAME_NOT_FOUND',
    error: 'Bad Request',
    message: `Application name not found for machine "${machineId}"`
  })
})

test('should accept controller name without dashes', async (t) => {
  const controllerName = 'nodasheshere'
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: controllerName
      }
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, controllerName)

  const { entities } = controlPlane.platformatic
  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)

  const application = applications[0]
  assert.strictEqual(application.name, controllerName)
  assert.strictEqual(application.id, applicationId)
})

test('should accept controller regardless of type', async (t) => {
  const controllerName = 'my-app-deployment'
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      controller: {
        name: controllerName,
        kind: 'Deployment' // Not a ReplicaSet, but that's OK
      }
    })
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 200, body)

  const {
    applicationId,
    applicationName: responseApplicationName
  } = JSON.parse(body)

  assert.strictEqual(responseApplicationName, controllerName)

  const { entities } = controlPlane.platformatic
  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)

  const application = applications[0]
  assert.strictEqual(application.name, controllerName)
  assert.strictEqual(application.id, applicationId)
})

test('should use existing machine data without fetching application name from machine details', async (t) => {
  const applicationName = 'existing-app'
  const machineId = 'existing-pod-1'
  const imageId = 'existing-image-1'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let kubernetesCallCount = 0
  await startMachinist(t, {
    getMachineDetails: (machineId) => {
      kubernetesCallCount++
      return {
        image: imageId,
        controller: { name: 'should-not-be-used' }
      }
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  // Pre-populate the database with an existing pod
  await controlPlane.testApi.saveInstance(
    applicationName,
    imageId,
    machineId
  )

  // Reset the call count after initial setup
  kubernetesCallCount = 0

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {} // No applicationName in body
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationName: responseApplicationName } = JSON.parse(body)
  assert.strictEqual(responseApplicationName, applicationName)

  // Verify that Kubernetes was called only once (for image consistency check)
  // and NOT for application name resolution
  assert.strictEqual(kubernetesCallCount, 1, 'Should only call Kubernetes once for image check')
})

test('should use existing machine data when applicationName in request matches database', async (t) => {
  const applicationName = 'matching-app'
  const machineId = 'matching-pod-1'
  const imageId = 'matching-image-1'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let kubernetesCallCount = 0
  await startMachinist(t, {
    getMachineDetails: (machineId) => {
      kubernetesCallCount++
      return {
        image: imageId,
        controller: { name: 'should-not-be-used' }
      }
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  // Pre-populate the database with an existing pod
  await controlPlane.testApi.saveInstance(
    applicationName,
    imageId,
    machineId
  )

  // Reset the call count after initial setup
  kubernetesCallCount = 0

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName } // Provide matching applicationName
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationName: responseApplicationName } = JSON.parse(body)
  assert.strictEqual(responseApplicationName, applicationName)

  // Verify that Kubernetes was called only once (for image consistency check)
  // and NOT for application name resolution
  assert.strictEqual(kubernetesCallCount, 1, 'Should only call Kubernetes once for image check')
})

test('should throw error when applicationName in request does not match database', async (t) => {
  const dbApplicationName = 'db-app'
  const requestApplicationName = 'different-app'
  const machineId = 'mismatched-pod-1'
  const imageId = 'mismatched-image-1'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let kubernetesCallCount = 0
  await startMachinist(t, {
    getMachineDetails: (machineId) => {
      kubernetesCallCount++
      return {
        image: imageId,
        controller: { name: 'should-not-be-used' }
      }
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_CACHE_RECOMMENDATIONS: 'false'
  })

  // Pre-populate the database with an existing pod
  await controlPlane.testApi.saveInstance(
    dbApplicationName,
    imageId,
    machineId
  )

  // Reset the call count after initial setup
  kubernetesCallCount = 0

  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName: requestApplicationName } // Provide non-matching applicationName
  })

  assert.strictEqual(statusCode, 400, body)

  const error = JSON.parse(body)
  // Under skew protection, which the tests above leave enabled in the environment, a refusal also tells the pod to
  // start its Durable Objects staged: see the test of the explicit versions
  delete error.context
  delete error.durableObjects
  assert.deepStrictEqual(error, {
    statusCode: 400,
    code: 'PLT_CONTROL_PLANE_MACHINE_ASSIGNED_TO_DIFFERENT_APPLICATION',
    error: 'Bad Request',
    message: `Machine "${machineId}" is assigned to a different application "${dbApplicationName}"`
  })

  // Verify that Kubernetes was NOT called for application name resolution
  // since we failed validation before getting to image check
  assert.strictEqual(kubernetesCallCount, 0, 'Should not call Kubernetes when validation fails early')
})

test('versioned machine should use appLabel as ICC application name', async (t) => {
  const appLabel = 'leads-demo'
  const versionLabel = 'v1.0.0'
  const machineId = randomUUID()
  const imageId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': versionLabel
      },
      controller: { name: `${appLabel}-${versionLabel}` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: `${appLabel}-${versionLabel}`, labels: {}, ports: [{ port: 3042 }] }],
    getMachines: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  // Do NOT pass applicationName — let the code derive it
  const { statusCode, body } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {}
  })

  assert.strictEqual(statusCode, 200, body)

  const { applicationName: responseApplicationName } = JSON.parse(body)
  // Without the fix, this would be 'leads-demo-v1.0.0' (controller name).
  // With the fix, versioned pods use appLabel as the ICC application name.
  assert.strictEqual(responseApplicationName, appLabel)

  const { entities } = controlPlane.platformatic
  const applications = await entities.application.find()
  assert.strictEqual(applications.length, 1)
  assert.strictEqual(applications[0].name, appLabel)
})

test('should auto-create version for pre-existing non-versioned deployment', async (t) => {
  const appLabel = 'auto-version-app'
  const oldImageTag = '1772117399617'
  const oldImage = `registry.example.com/my-app:${oldImageTag}`
  const newVersion = 'v2.0.0'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  // First deploy: non-versioned pod
  const oldMachineId = randomUUID()
  const oldImageId = randomUUID()

  let currentMachineDetails = null
  const appliedHTTPRoutes = []
  let machinesResponse = null
  await startMachinist(t, {
    getMachineDetails: () => currentMachineDetails,
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => {
      const version = labels['plt.dev/version']
      return [{
        name: version ? `${appLabel}-${version}` : appLabel,
        labels: {},
        ports: [{ port: 3042 }]
      }]
    },
    getMachines: () => machinesResponse ?? [],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    // Cookie mode explicitly: the assertions below count cookie pinning rules.
    // Without this they silently track PLT_SKEW_DEFAULT_ROUTING_MODE, whose default is
    // query -- where an unbaked version gets no pinning rule and the counts differ.
    PLT_SKEW_DEFAULT_ROUTING_MODE: 'cookie'
  })

  // Register the non-versioned pod (no skew labels)
  currentMachineDetails = {
    image: oldImageId,
    labels: {
      'app.kubernetes.io/name': appLabel
    },
    controller: { name: appLabel }
  }

  const res1 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${oldMachineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(oldMachineId)
    },
    body: {}
  })
  assert.strictEqual(res1.statusCode, 200, res1.body)

  // No versions registered yet
  const { entities } = controlPlane.platformatic
  const versionsAfterFirst = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versionsAfterFirst.length, 0)
  assert.strictEqual(appliedHTTPRoutes.length, 0)

  // Now deploy a versioned machine. getMachines returns the old non-versioned machine.
  machinesResponse = [{
    id: oldMachineId,
    image: oldImage,
    labels: { 'app.kubernetes.io/name': appLabel },
    controller: { name: appLabel }
  }]

  const newMachineId = randomUUID()
  const newImageId = randomUUID()
  currentMachineDetails = {
    image: newImageId,
    labels: {
      'app.kubernetes.io/name': appLabel,
      'plt.dev/version': newVersion
    },
    controller: { name: `${appLabel}-${newVersion}` }
  }

  const res2 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${newMachineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(newMachineId)
    },
    body: {}
  })
  assert.strictEqual(res2.statusCode, 200, res2.body)

  // Version registry should have 2 entries:
  // - old non-versioned (image tag) as draining
  // - new versioned as active
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 2)

  const oldVersion = versions.find(v => v.versionLabel === deriveVersion(oldImage))
  assert.ok(oldVersion, 'should have auto-created version for old deployment')
  assert.strictEqual(oldVersion.status, 'draining')
  assert.strictEqual(oldVersion.controllerName, appLabel)
  assert.strictEqual(oldVersion.serviceName, appLabel)
  assert.strictEqual(oldVersion.servicePort, 3042)

  const newVersionEntry = versions.find(v => v.versionLabel === newVersion)
  assert.ok(newVersionEntry, 'should have registered the new version')
  assert.strictEqual(newVersionEntry.status, 'active')

  // HTTPRoute should have been applied with draining rules
  assert.ok(appliedHTTPRoutes.length >= 1)
  const lastRoute = appliedHTTPRoutes[appliedHTTPRoutes.length - 1]
  // 2 draining rules (cookie + header) + 1 default = 3 rules
  assert.strictEqual(lastRoute.httpRoute.spec.rules.length, 3)
})

test('should auto-create version for non-versioned deployment even when other versions exist', async (t) => {
  const appLabel = 'auto-version-existing'
  const oldImageTag = '1772117399999'
  const oldImage = `registry.example.com/my-app:${oldImageTag}`

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const oldMachineId = randomUUID()
  const oldImageId = randomUUID()

  let currentMachineDetails = null
  const appliedHTTPRoutes = []
  let machinesResponse = null
  await startMachinist(t, {
    getMachineDetails: () => currentMachineDetails,
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: (namespace, labels) => {
      const version = labels['plt.dev/version']
      return [{
        name: version ? `${appLabel}-${version}` : appLabel,
        labels: {},
        ports: [{ port: 3042 }]
      }]
    },
    getMachines: () => machinesResponse ?? [],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const { entities } = controlPlane.platformatic

  // Register the non-versioned pod first (no skew labels) — this creates the application
  currentMachineDetails = {
    image: oldImageId,
    labels: { 'app.kubernetes.io/name': appLabel },
    controller: { name: appLabel }
  }

  const res1 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${oldMachineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(oldMachineId)
    },
    body: {}
  })
  assert.strictEqual(res1.statusCode, 200, res1.body)

  // Get the applicationId and deploymentId created by the pod registration
  const apps = await entities.application.find({
    where: { name: { eq: appLabel } }
  })
  const applicationId = apps[0].id
  const deployments = await entities.deployment.find({
    where: { applicationId: { eq: applicationId } }
  })
  const deploymentId = deployments[0].id

  // Pre-populate a stale expired version (simulates a previous deploy cycle)
  await entities.versionRegistry.save({
    input: {
      applicationId,
      deploymentId,
      appLabel,
      versionLabel: 'old-stale',
      controllerName: `${appLabel}-old`,
      serviceName: `${appLabel}-old`,
      servicePort: 3042,
      namespace: 'platformatic',
      pathPrefix: `/${appLabel}`,
      hostname: null,
      expirePolicy: 'workflow',
      status: 'expired'
    }
  })

  // Now deploy a versioned pod while the stale expired version exists
  machinesResponse = [{
    id: oldMachineId,
    image: oldImage,
    labels: { 'app.kubernetes.io/name': appLabel },
    controller: { name: appLabel }
  }]

  const newMachineId = randomUUID()
  currentMachineDetails = {
    image: randomUUID(),
    labels: {
      'app.kubernetes.io/name': appLabel,
      'plt.dev/version': 'v2'
    },
    controller: { name: `${appLabel}-v2` }
  }

  const res2 = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${newMachineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(newMachineId)
    },
    body: {}
  })
  assert.strictEqual(res2.statusCode, 200, res2.body)

  // Should have auto-created a version for the non-versioned pod
  // even though a stale expired version already existed
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })

  const autoCreated = versions.find(v => v.versionLabel === deriveVersion(oldImage))
  assert.ok(autoCreated, 'should auto-create version even when other versions exist')
  assert.strictEqual(autoCreated.status, 'draining')

  const v2 = versions.find(v => v.versionLabel === 'v2')
  assert.ok(v2)
  assert.strictEqual(v2.status, 'active')
})

// --- Workflow registration tests ---

async function startMockWorkflowService (t, opts = {}) {
  const workflowService = fastify({ keepAliveTimeout: 1 })
  const calls = { apps: [], bindings: [], handlers: [] }

  workflowService.post('/api/v1/apps', async (req, reply) => {
    calls.apps.push(req.body)
    reply.code(opts.appStatusCode || 201)
    return { appId: req.body.appId }
  })

  workflowService.post('/api/v1/apps/:appId/k8s-binding', async (req, reply) => {
    calls.bindings.push({ appId: req.params.appId, ...req.body })
    reply.code(opts.bindingStatusCode || 201)
    return {}
  })

  workflowService.post('/api/v1/apps/:appId/handlers', async (req, reply) => {
    calls.handlers.push({ appId: req.params.appId, ...req.body })
    reply.code(opts.handlerStatusCode || 201)
    return {}
  })

  t?.after(async () => { await workflowService.close() })
  await workflowService.listen({ port: 3060 })
  return { workflowService, calls }
}

test('plt.dev/workflow label triggers workflow app and handler registration', async (t) => {
  const machineId = randomUUID()
  const imageId = randomUUID()
  const appLabel = 'workflow-app'
  const versionLabel = 'v1'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': versionLabel,
        'plt.dev/workflow': 'true'
      },
      controller: { name: `${appLabel}-${versionLabel}` }
    }),
    getServicesByLabels: () => [{ name: `${appLabel}-${versionLabel}`, labels: {}, ports: [{ port: 3042 }] }],
    listGateways: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  const { calls } = await startMockWorkflowService(t)

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    PLT_WORKFLOW_URL: 'http://localhost:3060'
  })

  const { statusCode } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {}
  })

  assert.strictEqual(statusCode, 200)

  // Workflow app created
  assert.strictEqual(calls.apps.length, 1)
  assert.strictEqual(calls.apps[0].appId, appLabel)

  // K8s binding created
  assert.strictEqual(calls.bindings.length, 1)
  assert.strictEqual(calls.bindings[0].appId, appLabel)
  assert.strictEqual(calls.bindings[0].namespace, 'platformatic')

  // Handler registered with correct FQDN URLs
  assert.strictEqual(calls.handlers.length, 1)
  assert.strictEqual(calls.handlers[0].appId, appLabel)
  assert.strictEqual(calls.handlers[0].machineId, `platformatic/${versionLabel}`)
  assert.strictEqual(calls.handlers[0].deploymentVersion, versionLabel)
  assert.ok(calls.handlers[0].endpoints.workflow.includes(`${appLabel}-${versionLabel}.platformatic.svc.cluster.local:3042`))
  assert.ok(calls.handlers[0].endpoints.step.includes('.well-known/workflow/v1/step'))
  assert.ok(calls.handlers[0].endpoints.webhook.includes('.well-known/workflow/v1/webhook'))

  // Expire policy derived from workflow label in version registry
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].expirePolicy, 'workflow')
})

test('no workflow label does not trigger workflow registration', async (t) => {
  const machineId = randomUUID()
  const imageId = randomUUID()
  const appLabel = 'regular-app'
  const versionLabel = 'v1'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': versionLabel
      },
      controller: { name: `${appLabel}-${versionLabel}` }
    }),
    getServicesByLabels: () => [{ name: `${appLabel}-${versionLabel}`, labels: {}, ports: [{ port: 3042 }] }],
    listGateways: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  const { calls } = await startMockWorkflowService(t)

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    PLT_WORKFLOW_URL: 'http://localhost:3060'
  })

  const { statusCode } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: {}
  })

  assert.strictEqual(statusCode, 200)

  // No workflow calls made
  assert.strictEqual(calls.apps.length, 0)
  assert.strictEqual(calls.bindings.length, 0)
  assert.strictEqual(calls.handlers.length, 0)

  // Version registry uses default expire policy
  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].expirePolicy, 'http-traffic')
})

test('plt.dev/workflow label without version still registers app and binding', async (t) => {
  const applicationName = 'workflow-no-version'
  const machineId = randomUUID()
  const imageTag = `${Date.now()}`
  const imageId = `plt.localreg/plt-local/${applicationName}:${imageTag}`

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': applicationName,
        'plt.dev/workflow': 'true'
      },
      controller: { name: applicationName }
    }),
    getServicesByLabels: () => [{ name: applicationName, labels: {}, ports: [{ port: 3042 }] }]
  })

  const { calls } = await startMockWorkflowService(t)

  const controlPlane = await startControlPlane(t, {}, {
    PLT_WORKFLOW_URL: 'http://localhost:3060'
  })

  const { statusCode } = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body: { applicationName }
  })

  assert.strictEqual(statusCode, 200)

  // App and binding created
  assert.strictEqual(calls.apps.length, 1)
  assert.strictEqual(calls.bindings.length, 1)

  // Handler registered with the derived plt_ id as deployment version (no plt.dev/version label)
  assert.strictEqual(calls.handlers.length, 1)
  assert.strictEqual(calls.handlers[0].deploymentVersion, deriveVersion(imageId))
  assert.ok(calls.handlers[0].endpoints.workflow.includes(`${applicationName}.platformatic.svc.cluster.local:3042`))
})

// ── Query-string skew protection: build-time deployment id ──

async function startVersionedApp (t, { appLabel, versionLabel, imageId }) {
  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: imageId,
      labels: {
        'app.kubernetes.io/name': appLabel,
        'plt.dev/version': versionLabel
      },
      controller: { name: `${appLabel}-${versionLabel}` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: `${appLabel}-${versionLabel}`, labels: {}, ports: [{ port: 3042 }] }],
    getMachines: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  return startControlPlane(t, {}, { PLT_FEATURE_SKEW_PROTECTION: 'true' })
}

async function register (controlPlane, machineId, body) {
  return controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: {
      'content-type': 'application/json',
      ...generateMachineHeaders(machineId)
    },
    body
  })
}

test('registration records the build deployment id the pod reports', async (t) => {
  const appLabel = 'baked-app'
  const versionLabel = 'v1.0.0'
  const machineId = randomUUID()

  const controlPlane = await startVersionedApp(t, { appLabel, versionLabel, imageId: randomUUID() })

  const { statusCode, body } = await register(controlPlane, machineId, {
    buildDeploymentId: versionLabel
  })
  assert.strictEqual(statusCode, 200, body)

  const { entities } = controlPlane.platformatic
  const [version] = await entities.versionRegistry.find({
    where: { versionLabel: { eq: versionLabel } }
  })
  // Built with its own label, so this version can be pinned by ?dpl.
  assert.strictEqual(version.buildDeploymentId, versionLabel)
})

test('a pod that reports no build deployment id leaves the version cookie-pinned', async (t) => {
  const appLabel = 'unbaked-app'
  const versionLabel = 'v1.0.0'
  const machineId = randomUUID()

  const controlPlane = await startVersionedApp(t, { appLabel, versionLabel, imageId: randomUUID() })

  const { statusCode, body } = await register(controlPlane, machineId, {})
  assert.strictEqual(statusCode, 200, body)

  const { entities } = controlPlane.platformatic
  const [version] = await entities.versionRegistry.find({
    where: { versionLabel: { eq: versionLabel } }
  })
  assert.strictEqual(version.buildDeploymentId, null)
})

test('a build deployment id that drifted from the version label is still recorded', async (t) => {
  const appLabel = 'drifted-app'
  const versionLabel = 'v1.0.0'
  const machineId = randomUUID()

  const controlPlane = await startVersionedApp(t, { appLabel, versionLabel, imageId: randomUUID() })

  // CI baked a git SHA but deployed under a different version label. Recorded
  // verbatim so the UI can show the drift rather than a bare failed check.
  const { statusCode, body } = await register(controlPlane, machineId, {
    buildDeploymentId: 'abc123def456'
  })
  assert.strictEqual(statusCode, 200, body)

  const { entities } = controlPlane.platformatic
  const [version] = await entities.versionRegistry.find({
    where: { versionLabel: { eq: versionLabel } }
  })
  assert.strictEqual(version.buildDeploymentId, 'abc123def456')
})

test('an unlabelled workload takes its version from the baked deployment id', async (t) => {
  const appLabel = 'unlabelled-app'
  const bakedId = 'a1b2c3d4e5f6'
  const machineId = randomUUID()

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  // No plt.dev/version label: without the baked id ICC would derive a plt_ id
  // from the image digest, which could never match the ?dpl in these assets.
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: 'registry.example.com/my-app:latest',
      imageDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      labels: { 'app.kubernetes.io/name': appLabel },
      controller: { name: appLabel }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: appLabel, labels: {}, ports: [{ port: 3042 }] }],
    getMachines: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  const controlPlane = await startControlPlane(t, {}, { PLT_FEATURE_SKEW_PROTECTION: 'true' })

  const { statusCode, body } = await register(controlPlane, machineId, {
    buildDeploymentId: bakedId
  })
  assert.strictEqual(statusCode, 200, body)

  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(versions.length, 1)
  // The baked id became the version, so dpl == versionLabel holds and the
  // version is query-capable.
  assert.strictEqual(versions[0].versionLabel, bakedId)
  assert.strictEqual(versions[0].buildDeploymentId, bakedId)
})

test('an explicit version label still wins over the baked deployment id', async (t) => {
  const appLabel = 'declared-app'
  const versionLabel = 'v4.0.0'
  const machineId = randomUUID()

  const controlPlane = await startVersionedApp(t, { appLabel, versionLabel, imageId: randomUUID() })

  // The declaration is the caller's responsibility; ICC does not override it,
  // it reports the mismatch and leaves the version not query-capable.
  const { statusCode, body } = await register(controlPlane, machineId, {
    buildDeploymentId: 'something-else'
  })
  assert.strictEqual(statusCode, 200, body)

  const { entities } = controlPlane.platformatic
  const [version] = await entities.versionRegistry.find({
    where: { appLabel: { eq: appLabel } }
  })
  assert.strictEqual(version.versionLabel, versionLabel)
  assert.strictEqual(version.buildDeploymentId, 'something-else')
})

test('a restarted draining pod must not pull production traffic back', async (t) => {
  // registerVersion returns early for a version that already exists. Without the
  // resulting status, a restarted draining pod looked exactly like a cutover
  // candidate, and getDesiredRouting names whatever label it is given as
  // production regardless of status -- so the route flipped back to the old
  // version while the registry still said `draining`.
  const applicationName = 'test-app-draining-restart'
  const appLabel = 'draining-restart-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  let currentVersion = 'v1.0.0'
  const images = { 'v1.0.0': randomUUID(), 'v2.0.0': randomUUID() }
  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: images[currentVersion],
      labels: { 'app.kubernetes.io/name': appLabel, 'plt.dev/version': currentVersion },
      controller: { name: `${appLabel}-${currentVersion}` }
    }),
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: `${appLabel}-${currentVersion}`, labels: {}, ports: [{ port: 3042 }] }],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    PLT_SKEW_DEFAULT_ROUTING_MODE: 'cookie'
  })

  async function register () {
    const machineId = randomUUID()
    const res = await controlPlane.inject({
      method: 'POST',
      url: `/pods/${machineId}/instance`,
      headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
      body: { applicationName }
    })
    assert.strictEqual(res.statusCode, 200, res.body)
  }

  await register() // v1 active
  currentVersion = 'v2.0.0'
  await register() // v2 active, v1 draining

  const { entities } = controlPlane.platformatic
  const afterCutover = await entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  assert.strictEqual(afterCutover.find(v => v.versionLabel === 'v2.0.0').status, 'active')
  assert.strictEqual(afterCutover.find(v => v.versionLabel === 'v1.0.0').status, 'draining')

  // A v1 pod restarts and re-registers.
  currentVersion = 'v1.0.0'
  await register()

  const after = await entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  assert.strictEqual(after.find(v => v.versionLabel === 'v1.0.0').status, 'draining',
    'the restarted pod must not reactivate its version')
  assert.strictEqual(after.find(v => v.versionLabel === 'v2.0.0').status, 'active')

  // And the live route must still send default traffic to v2.
  const last = appliedHTTPRoutes.at(-1).httpRoute
  const defaultRule = last.spec.rules.find(r => !r.matches[0].headers && !r.matches[0].queryParams)
  assert.strictEqual(defaultRule.backendRefs[0].name, `${appLabel}-v2.0.0`,
    'production traffic must stay on the active version')
})

test('with skew protection disabled a registered version still becomes active', async (t) => {
  // Registration asks to be deferred until its route exists, but with skew off
  // the gateway actuator is not decorated and the pending-apply checker does not
  // run -- so nobody would ever route or confirm it. The version must therefore
  // not be deferred at all. The existing disabled-skew test cannot show this: its
  // service lookup returns [], so no registry row is created.
  const applicationName = 'test-app-skew-off'
  const appLabel = 'skew-off-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  await startMachinist(t, {
    getMachineDetails: () => ({
      image: randomUUID(),
      labels: { 'app.kubernetes.io/name': appLabel, 'plt.dev/version': 'v1.0.0' },
      controller: { name: `${appLabel}-v1.0.0` },
      // Explicitly NOT ready: readiness alone also causes deferral, so a
      // pre-Ready pod is the case that strands with no checker to recover it.
      ready: false
    }),
    getServicesByLabels: () => [{ name: `${appLabel}-v1.0.0`, labels: {}, ports: [{ port: 3042 }] }]
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'false'
  })

  const machineId = randomUUID()
  const res = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
    body: { applicationName }
  })
  assert.strictEqual(res.statusCode, 200, res.body)

  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  // Asserted, not tolerated: a conditional check passes vacuously if the row is
  // never created, which is exactly how this case stayed hidden before.
  assert.strictEqual(versions.length, 1, 'the version must be registered')
  assert.notStrictEqual(versions[0].status, 'pending-apply',
    'nothing would ever confirm it, so it must not be left in the funnel')
})

test('a version is not confirmed active when no gateway exists to route it', async (t) => {
  // applyHTTPRoute resolves to null when discovery finds no Gateway. Treating
  // that as success would activate a version with no route at all.
  const applicationName = 'test-app-no-gateway'
  const appLabel = 'no-gateway-app'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: () => ({
      image: randomUUID(),
      labels: { 'app.kubernetes.io/name': appLabel, 'plt.dev/version': 'v1.0.0' },
      controller: { name: `${appLabel}-v1.0.0` }
    }),
    listGateways: () => [], // no Gateway in the namespace
    getServicesByLabels: () => [{ name: `${appLabel}-v1.0.0`, labels: {}, ports: [{ port: 3042 }] }],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push({ namespace, httpRoute })
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true'
  })

  const machineId = randomUUID()
  const res = await controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
    body: { applicationName }
  })
  assert.strictEqual(res.statusCode, 200, res.body)

  assert.strictEqual(appliedHTTPRoutes.length, 0, 'there was no gateway to apply to')

  const { entities } = controlPlane.platformatic
  const versions = await entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].status, 'pending-apply',
    'it must not be active with no route; the checker retries once a Gateway exists')
})

test('a workload rolled in place to a new image keeps its version', async (t) => {
  const appLabel = 'rolling-app'
  const firstImage = 'registry.example.com/rolling-app:1.0.0'
  const firstDigest = 'sha256:1111111111111111111111111111111111111111111111111111111111111111'
  const secondImage = 'registry.example.com/rolling-app:1.1.0'
  const secondDigest = 'sha256:2222222222222222222222222222222222222222222222222222222222222222'

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  // One Deployment, no plt.dev/version label and no baked deployment id,
  // rolled from one image to the next: the deployer's rolling update, not one
  // Deployment per version. ICC derives the version from the image itself.
  const machines = {}
  const appliedHTTPRoutes = []
  await startMachinist(t, {
    getMachineDetails: (machineId) => machines[machineId],
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: appLabel, labels: {}, ports: [{ port: 3042 }] }],
    getMachines: () => [],
    applyHTTPRoute: (namespace, httpRoute) => {
      appliedHTTPRoutes.push(httpRoute)
      return httpRoute
    }
  })

  const controlPlane = await startControlPlane(t, {}, { PLT_FEATURE_SKEW_PROTECTION: 'true' })
  const { entities } = controlPlane.platformatic

  const firstPod = randomUUID()
  machines[firstPod] = {
    image: firstImage,
    imageDigest: firstDigest,
    labels: { 'app.kubernetes.io/name': appLabel },
    controller: { name: appLabel }
  }
  const first = await register(controlPlane, firstPod, {})
  assert.strictEqual(first.statusCode, 200, first.body)
  const firstLabel = deriveVersion(`${firstImage}@${firstDigest}`)
  assert.strictEqual(JSON.parse(first.body).deploymentVersion, firstLabel)

  // The rollout: a pod of the new image on the same Deployment.
  const secondPod = randomUUID()
  machines[secondPod] = {
    image: secondImage,
    imageDigest: secondDigest,
    labels: { 'app.kubernetes.io/name': appLabel },
    controller: { name: appLabel }
  }
  const second = await register(controlPlane, secondPod, {})
  assert.strictEqual(second.statusCode, 200, second.body)
  // The pod is told the version ICC kept, not one derived from its own image.
  assert.strictEqual(JSON.parse(second.body).deploymentVersion, firstLabel)
  assert.notStrictEqual(deriveVersion(`${secondImage}@${secondDigest}`), firstLabel)

  const versions = await entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  assert.strictEqual(versions.length, 1)
  assert.strictEqual(versions[0].versionLabel, firstLabel)
  assert.strictEqual(versions[0].status, 'active')
  // The version now points at the rolled image's ICC deployment.
  const deployments = await entities.deployment.find({ where: { id: { eq: versions[0].deploymentId } } })
  assert.strictEqual(deployments[0].imageId, secondImage)

  // Nothing drains, so the live route has the default rule only.
  const lastRoute = appliedHTTPRoutes[appliedHTTPRoutes.length - 1]
  assert.strictEqual(lastRoute.spec.rules.length, 1)

  const audits = await entities.versionAudit.find({
    where: { applicationId: { eq: versions[0].applicationId }, reason: { eq: 'in-place-rollout' } }
  })
  assert.strictEqual(audits.length, 1)
  assert.strictEqual(audits[0].versionLabel, firstLabel)
  assert.notStrictEqual(audits[0].detail.before.deploymentId, audits[0].detail.after.deploymentId)

  // A restart of the new pod (already known to ICC) reports the same version.
  const again = await register(controlPlane, secondPod, {})
  assert.strictEqual(again.statusCode, 200, again.body)
  assert.strictEqual(JSON.parse(again.body).deploymentVersion, firstLabel)
})

test('workflow handlers of an in-place rollout register under the version registration settles on', async (t) => {
  const appLabel = 'rolling-workflow-app'
  const image = `registry.example.com/${appLabel}`

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t)
  await startMainService(t)

  const machines = {}
  await startMachinist(t, {
    getMachineDetails: (machineId) => machines[machineId],
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    getServicesByLabels: () => [{ name: appLabel, labels: {}, ports: [{ port: 3042 }] }],
    getMachines: () => [],
    applyHTTPRoute: (namespace, httpRoute) => httpRoute
  })

  const { calls } = await startMockWorkflowService(t)

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    PLT_WORKFLOW_URL: 'http://localhost:3060'
  })
  // The application exists already; only its first version is being decided.
  await controlPlane.testApi.saveInstance(appLabel, `${image}:bootstrap`, randomUUID())

  // Two images of one Deployment, no version label, registering at once. When
  // neither sees the other's version while resolving its label, the locked
  // registration folds the second into the first after the label was chosen.
  const pods = [randomUUID(), randomUUID()]
  const tags = ['1.0.0', '1.1.0']
  for (let i = 0; i < pods.length; i++) {
    machines[pods[i]] = {
      image: `${image}:${tags[i]}`,
      imageDigest: `sha256:${String(i + 3).repeat(64)}`,
      labels: { 'app.kubernetes.io/name': appLabel, 'plt.dev/workflow': 'true' },
      controller: { name: appLabel }
    }
  }

  const responses = await Promise.all(pods.map(machineId => register(controlPlane, machineId, {})))
  for (const response of responses) assert.strictEqual(response.statusCode, 200, response.body)

  const versions = await controlPlane.platformatic.entities.versionRegistry.find({ where: { appLabel: { eq: appLabel } } })
  assert.strictEqual(versions.length, 1)
  const label = versions[0].versionLabel

  // The pods, and the queue handlers registered for them, all use that version.
  assert.deepStrictEqual(responses.map(r => JSON.parse(r.body).deploymentVersion), [label, label])
  assert.strictEqual(calls.handlers.length, 2)
  assert.deepStrictEqual(calls.handlers.map(h => h.deploymentVersion), [label, label])
})

test('explicit versions reuse their deployment on scale-up but not across version labels', async (t) => {
  const appLabel = `version-replicas-${randomUUID()}`
  const machines = new Map()
  const scalerControllers = []
  let serviceAvailable = true

  await startActivities(t)
  await startCompliance(t)
  await startMetrics(t)
  await startScaler(t, { saveMachineController: controller => scalerControllers.push(controller) })
  await startMainService(t)
  await startMachinist(t, {
    getMachineDetails: machineId => machines.get(machineId),
    getMachines: () => [],
    getServicesByLabels: (namespace, labels) => serviceAvailable
      ? [{
          name: `${appLabel}-${labels['plt.dev/version']}`,
          labels: {},
          ports: [{ port: 3042 }]
        }]
      : [],
    listGateways: () => [{
      metadata: { name: 'platform-gateway', namespace: 'platformatic' },
      spec: { gatewayClassName: 'eg', listeners: [{ name: 'http', protocol: 'HTTP', port: 80 }] }
    }],
    applyHTTPRoute: (namespace, route) => route
  })

  const controlPlane = await startControlPlane(t, {}, {
    PLT_FEATURE_SKEW_PROTECTION: 'true',
    PLT_SKEW_DEFAULT_ROUTING_MODE: 'cookie'
  })
  const { entities } = controlPlane.platformatic

  const addPod = (versionLabel, image, controllerName = `${appLabel}-${versionLabel}`) => {
    const machineId = randomUUID()
    machines.set(machineId, {
      image,
      ready: true,
      labels: { 'app.kubernetes.io/name': appLabel, 'plt.dev/version': versionLabel },
      controller: { name: controllerName }
    })
    return machineId
  }
  const registerPod = machineId => controlPlane.inject({
    method: 'POST',
    url: `/pods/${machineId}/instance`,
    headers: { 'content-type': 'application/json', ...generateMachineHeaders(machineId) },
    body: {}
  })
  const deploymentOf = async machineId => {
    const instances = await entities.instance.find({ where: { machineId: { eq: machineId } } })
    assert.strictEqual(instances.length, 1)
    return instances[0].deploymentId
  }

  const first = addPod('v1', 'image:1')
  assert.strictEqual((await registerPod(first)).statusCode, 200)
  const firstDeployment = await deploymentOf(first)

  const second = addPod('v2', 'image:2')
  assert.strictEqual((await registerPod(second)).statusCode, 200)
  assert.notStrictEqual(await deploymentOf(second), firstDeployment)

  const replicas = [addPod('v1', 'image:1'), addPod('v1', 'image:1')]
  const responses = await Promise.all(replicas.map(registerPod))
  for (const response of responses) assert.strictEqual(response.statusCode, 200, response.body)
  for (const machineId of replicas) assert.strictEqual(await deploymentOf(machineId), firstDeployment)
  assert.strictEqual((await entities.generation.find()).length, 2)
  assert.strictEqual(scalerControllers.length, 2)

  // If service discovery briefly fails, retry without creating a generation.
  serviceAvailable = false
  const waiting = addPod('v1', 'image:1')
  const unavailable = await registerPod(waiting)
  assert.strictEqual(unavailable.statusCode, 503, unavailable.body)
  assert.strictEqual((await entities.generation.find()).length, 2)
  serviceAvailable = true
  assert.strictEqual((await registerPod(waiting)).statusCode, 200)
  assert.strictEqual(await deploymentOf(waiting), firstDeployment)

  const wrongImage = addPod('v1', 'image:changed')
  const mismatch = await registerPod(wrongImage)
  assert.strictEqual(mismatch.statusCode, 409, mismatch.body)
  assert.strictEqual(JSON.parse(mismatch.body).code, 'PLT_CONTROL_PLANE_VERSION_DEPLOYMENT_MISMATCH')
  // A refused pod is told to start its Durable Objects staged: it is part of no accepted version. The rest of the
  // error is the usual one, and a failure of ICC itself says nothing.
  assert.deepStrictEqual(JSON.parse(mismatch.body).context, { version: { staged: true } })
  // And for a watt-extra which predates the context
  assert.deepStrictEqual(JSON.parse(mismatch.body).durableObjects, { staged: true })
  assert.strictEqual(JSON.parse(mismatch.body).statusCode, 409)
  assert.strictEqual(JSON.parse(mismatch.body).error, 'Conflict')
  assert.match(JSON.parse(mismatch.body).message, /already bound to another controller or image/)
  assert.strictEqual(JSON.parse(unavailable.body).context, undefined)
  assert.strictEqual(JSON.parse(unavailable.body).durableObjects, undefined)
  assert.strictEqual((await entities.generation.find()).length, 2)

  // A reconnect from the same pod also remains on its original deployment.
  assert.strictEqual((await registerPod(replicas[0])).statusCode, 200)
  assert.strictEqual(await deploymentOf(replicas[0]), firstDeployment)
  assert.strictEqual((await entities.generation.find()).length, 2)

  // A new label is a new rollout even if it brings back a previously used image.
  const third = addPod('v3', 'image:1')
  assert.strictEqual((await registerPod(third)).statusCode, 200)
  assert.notStrictEqual(await deploymentOf(third), firstDeployment)
  assert.strictEqual((await entities.generation.find()).length, 3)

  await controlPlane.expireVersion(appLabel, 'v1', { logger: controlPlane.log })
  const latePod = addPod('v1', 'image:1')
  const late = await registerPod(latePod)
  assert.strictEqual(late.statusCode, 409, late.body)
  assert.strictEqual(JSON.parse(late.body).code, 'PLT_CONTROL_PLANE_VERSION_LABEL_EXPIRED')
  assert.strictEqual((await entities.generation.find()).length, 3)

  // Two first pods of a new label must not both create a generation.
  const concurrent = [addPod('v4', 'image:4'), addPod('v4', 'image:4')]
  const firstResponses = await Promise.all(concurrent.map(registerPod))
  for (const response of firstResponses) assert.strictEqual(response.statusCode, 200, response.body)
  assert.strictEqual(await deploymentOf(concurrent[0]), await deploymentOf(concurrent[1]))
  assert.strictEqual((await entities.generation.find()).length, 4)
  assert.strictEqual(scalerControllers.length, 4)
})
