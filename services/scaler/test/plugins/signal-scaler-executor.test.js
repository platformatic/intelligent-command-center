'use strict'

const { test } = require('node:test')
const { strict: assert } = require('node:assert')
const { buildServer, startMachinist } = require('../helper')
const { randomUUID } = require('crypto')

function createTestController (applicationId, replicas = 2) {
  const deploymentId = randomUUID()
  return {
    applicationId,
    deploymentId,
    controllerId: 'test-controller-' + Date.now(),
    namespace: 'default',
    providerMetadata: { kind: 'Deployment', apiVersion: 'apps/v1' },
    replicas
  }
}

function createMetricsSamples (count, eluValue, heapValue, eluThreshold = 0.75, heapThreshold = 250, workerId = 'worker-0') {
  const now = Date.now()
  const base = Math.floor(now / 1000) * 1000
  const eluTuples = []
  const heapTuples = []
  for (let i = count; i >= 1; i--) {
    const timestamp = base - i * 1000
    eluTuples.push([timestamp, eluValue])
    heapTuples.push([timestamp, heapValue])
  }
  return {
    elu: {
      options: { threshold: eluThreshold },
      workers: { [workerId]: { values: eluTuples } }
    },
    heap: {
      options: { threshold: heapThreshold, heapTotal: 512 },
      workers: { [workerId]: { values: heapTuples } }
    }
  }
}

test('signal-scaler-executor should be registered correctly', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  assert.ok(app.signalScalerExecutor, 'signalScalerExecutor should be decorated on app')
  assert.strictEqual(typeof app.signalScalerExecutor.processSignals, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.checkScalingOnSignals, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.getScaleConfig, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.executeScaling, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.initialize, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.onConnect, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.onReady, 'function')
  assert.strictEqual(typeof app.signalScalerExecutor.onDisconnect, 'function')
  assert.ok(app.signalScalerExecutor.predictor, 'predictor should be available')
})

test('getScaleConfig should return config when available', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  const applicationId = randomUUID()
  await app.platformatic.entities.applicationScaleConfig.save({
    input: {
      applicationId,
      minPods: 2,
      maxPods: 8
    }
  })

  const config = await app.signalScalerExecutor.getScaleConfig(applicationId)
  assert.strictEqual(config.minPods, 2)
  assert.strictEqual(config.maxPods, 8)
})

test('getScaleConfig should return undefined when no config found', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  const config = await app.signalScalerExecutor.getScaleConfig(randomUUID())
  assert.strictEqual(config.minPods, undefined)
  assert.strictEqual(config.maxPods, undefined)
})

test('initialize should set up application state', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  const applicationId = randomUUID()
  const controllerData = createTestController(applicationId, 2)

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  // Initialize should not throw
  await app.signalScalerExecutor.initialize()

  // Can initialize multiple times without error
  await app.signalScalerExecutor.initialize()
})

test('onReady, onConnect and onDisconnect should manage instance lifecycle', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const timestamp = Date.now()

  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  const controllerId = controllerData.controllerId

  // onConnect before ready should not throw (instance doesn't exist yet, no-op)
  await app.signalScalerExecutor.onConnect(applicationId, controllerId, runtimeId, timestamp)

  // onReady should register the instance
  await app.signalScalerExecutor.onReady(applicationId, controllerId, deploymentId, podId, runtimeId, timestamp)

  // onDisconnect should not throw
  await app.signalScalerExecutor.onDisconnect(applicationId, controllerId, runtimeId, timestamp + 1000)

  // onConnect after disconnect should reactivate (not throw)
  await app.signalScalerExecutor.onConnect(applicationId, controllerId, runtimeId, timestamp + 2000)
})

test('processSignals should store metrics and return alerts', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // Mock as leader for this test
  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  // Create metrics samples with high ELU to trigger alert
  const serviceId = 'test-service'
  const samples = createMetricsSamples(5, 0.9, 100) // ELU 0.9 > threshold 0.75

  const signals = {
    [serviceId]: samples
  }

  const result = await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals,
    batchStartedAt: Date.now()
  })

  assert.ok(Array.isArray(result.alerts), 'Should return alerts array')
  assert.ok(result.alerts.find(a => a.serviceId === serviceId), 'Should have alert for service with high ELU')

  // Verify alert was created in database
  const alerts = await app.platformatic.entities.alert.find({
    where: {
      applicationId: { eq: applicationId },
      podId: { eq: podId }
    }
  })

  assert.strictEqual(alerts.length, 1, 'Should create exactly one alert')
  assert.strictEqual(alerts[0].applicationId, applicationId)
  assert.strictEqual(alerts[0].serviceId, serviceId)
  assert.strictEqual(alerts[0].podId, podId)
})

test('processSignals should not create alerts when metrics are below threshold', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // Mock as leader for this test
  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  // Create metrics samples with low ELU (below threshold)
  const serviceId = 'test-service'
  const samples = createMetricsSamples(5, 0.3, 50) // ELU 0.3 < threshold 0.75

  const signals = {
    [serviceId]: samples
  }

  const result = await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals,
    batchStartedAt: Date.now()
  })

  assert.ok(Array.isArray(result.alerts), 'Should return alerts array')
  assert.deepStrictEqual(result.alerts, [], 'Should have no alerts for low metrics')

  // Verify no alert was created in database
  const alerts = await app.platformatic.entities.alert.find({
    where: {
      applicationId: { eq: applicationId },
      podId: { eq: podId }
    }
  })

  assert.strictEqual(alerts.length, 0, 'Should not create any alerts')
})

test('checkScalingOnSignals should handle errors gracefully', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // checkScalingOnSignals for unknown app should not throw but handle gracefully
  const result = await app.signalScalerExecutor.checkScalingOnSignals({ applicationId: randomUUID(), controllerId: 'test-controller' })

  assert.ok(result.success, 'Should return success')
  assert.ok(result.timestamp, 'Should have timestamp')
})

test('processSignals should handle multiple services', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // Mock as leader for this test
  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  // Create metrics for multiple services
  const signals = {
    'service-1': createMetricsSamples(5, 0.9, 100), // High ELU
    'service-2': createMetricsSamples(5, 0.3, 50), // Low ELU
    'service-3': createMetricsSamples(5, 0.85, 80) // High ELU
  }

  const result = await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals,
    batchStartedAt: Date.now()
  })

  assert.ok(Array.isArray(result.alerts), 'Should return alerts array')
  assert.ok(result.alerts.find(a => a.serviceId === 'service-1'), 'Should have alert for service-1 (high ELU)')
  assert.strictEqual(result.alerts.find(a => a.serviceId === 'service-2'), undefined, 'Should not have alert for service-2 (low ELU)')
  assert.ok(result.alerts.find(a => a.serviceId === 'service-3'), 'Should have alert for service-3 (high ELU)')

  // Verify alerts were created in database
  const alerts = await app.platformatic.entities.alert.find({
    where: {
      applicationId: { eq: applicationId },
      podId: { eq: podId }
    }
  })

  assert.strictEqual(alerts.length, 2, 'Should create alerts for high ELU services only')
})

test('concurrent processSignals calls should be handled correctly', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // Mock as leader for this test
  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  // Create two different metric batches
  const signals1 = {
    'service-1': createMetricsSamples(5, 0.9, 100)
  }

  const signals2 = {
    'service-2': createMetricsSamples(5, 0.85, 90)
  }

  // Run concurrently
  const results = await Promise.all([
    app.signalScalerExecutor.processSignals({
      applicationId,
      controllerId: controllerData.controllerId,
      podId,
      runtimeId,
      deploymentId,
      signals: signals1,
      batchStartedAt: Date.now()
    }),
    app.signalScalerExecutor.processSignals({
      applicationId,
      controllerId: controllerData.controllerId,
      podId,
      runtimeId,
      deploymentId,
      signals: signals2,
      batchStartedAt: Date.now()
    })
  ])

  // Both should complete without error
  assert.ok(results[0].alerts, 'First call should return alerts')
  assert.ok(results[1].alerts, 'Second call should return alerts')

  // Both services should have triggered alerts
  const alerts = await app.platformatic.entities.alert.find({
    where: {
      applicationId: { eq: applicationId }
    }
  })

  assert.strictEqual(alerts.length, 2, 'Should create alerts from both concurrent calls')
})

test('processSignals should not scale when controller has scalingDisabled', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId
  controllerData.scalingDisabled = true

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  const signals = {
    'service-1': createMetricsSamples(5, 0.9, 100)
  }

  await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals,
    batchStartedAt: Date.now()
  })

  // Verify no scale events were created — scaling is disabled
  const scaleEvents = await app.platformatic.entities.scaleEvent.find({
    where: { applicationId: { eq: applicationId } }
  })
  assert.strictEqual(scaleEvents.length, 0)
})

test('non-leader should not trigger scaling but should forward to leader', async (t) => {
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  // Mock as non-leader
  app.isScalerLeader = () => false
  let notifyScalerCalled = false
  app.notifySignalScaler = async (appId, ctrlId) => {
    notifyScalerCalled = true
    assert.ok(appId, 'Should pass applicationId to notifySignalScaler')
  }

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({
    input: controllerData
  })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  const signals = {
    'service-1': createMetricsSamples(5, 0.9, 100)
  }

  const result = await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals,
    batchStartedAt: Date.now()
  })

  assert.ok(result.alerts, 'Should still return alerts')
  assert.ok(notifyScalerCalled, 'Should call notifySignalScaler when not leader')
})

test('a scale event triggered by the saturation keeps the snapshot of the saturation', async (t) => {
  await startMachinist(t)
  const app = await buildServer(t, { PLT_SCALER_ALGORITHM_VERSION: 'v2' })

  app.isScalerLeader = () => true

  const applicationId = randomUUID()
  const deploymentId = randomUUID()
  const podId = 'test-pod-1'
  const runtimeId = randomUUID()
  const controllerData = createTestController(applicationId, 2)
  controllerData.deploymentId = deploymentId

  await app.platformatic.entities.controller.save({ input: controllerData })

  await app.signalScalerExecutor.initialize()
  await app.signalScalerExecutor.onReady(applicationId, controllerData.controllerId, deploymentId, podId, runtimeId, Date.now() - 60000)

  // The ELU and the heap are quiet: the application holds three times the objects it has room for
  const samples = createMetricsSamples(5, 0.1, 50)
  samples.lavoratore_saturation = {
    options: { threshold: 0.9 },
    workers: { 'worker-0': { values: samples.elu.workers['worker-0'].values.map(([timestamp]) => [timestamp, 3]) } }
  }

  const result = await app.signalScalerExecutor.processSignals({
    applicationId,
    controllerId: controllerData.controllerId,
    podId,
    runtimeId,
    deploymentId,
    signals: { objects: samples },
    batchStartedAt: Date.now()
  })

  // No alert, nor flamegraph, for a metric which is not the work of a thread
  assert.deepStrictEqual(result.alerts, [])

  let scaleEvents = []

  for (let i = 0; i < 100 && scaleEvents.length === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    scaleEvents = await app.platformatic.entities.scaleEvent.find({
      where: { applicationId: { eq: applicationId }, direction: { eq: 'up' } }
    })
  }

  assert.strictEqual(scaleEvents.length, 1, 'The saturation should scale the application up')
  assert.strictEqual(scaleEvents[0].triggerService, 'objects')
  assert.strictEqual(scaleEvents[0].triggerMetric, 'lavoratore_saturation')
  assert.match(scaleEvents[0].reason, /The saturation of "objects" application is at 300%, above the 90% threshold\./)

  let snapshots = []

  for (let i = 0; i < 50 && snapshots.length < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    snapshots = await app.platformatic.entities.metricSnapshot.find({
      where: { scaleEventId: { eq: scaleEvents[0].id } }
    })
  }

  assert.deepStrictEqual(snapshots.map(snapshot => snapshot.metricName).sort(), ['elu', 'heap', 'lavoratore_saturation'])

  const saturation = snapshots.find(snapshot => snapshot.metricName === 'lavoratore_saturation')
  assert.strictEqual(saturation.serviceId, 'objects')
  assert.strictEqual(saturation.data.threshold, 0.9)
  assert.ok(saturation.data.history.length > 0)
})
