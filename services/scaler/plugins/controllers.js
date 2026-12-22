/// <reference path="../global.d.ts" />

'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const errors = require('../lib/errors')
const { findActiveController } = require('../lib/active-controller')

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const controlPlaneUrl = app.env.PLT_CONTROL_PLANE_URL.replace(/\/+$/, '')

  app.decorate('getApplicationController', async (applicationId) => {
    const controllers = await app.platformatic.entities.controller.find({
      where: { applicationId: { eq: applicationId } },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 1
    })
    return controllers.length === 1 ? controllers[0] : null
  })

  app.decorate('getApplicationControllers', async (applicationId) => {
    return app.platformatic.entities.controller.find({
      where: { applicationId: { eq: applicationId } },
      orderBy: [{ field: 'createdAt', direction: 'desc' }]
    })
  })

  // The dashboard must keep showing the serving version while a newer skew
  // version is pending activation. The normal application-controller lookup
  // intentionally returns the newest controller and remains the right choice
  // for paths which explicitly operate on the latest deployment.
  app.decorate('getActiveApplicationController', async (applicationId) => {
    const controllers = await app.getApplicationControllers(applicationId)
    if (controllers.length < 2) return controllers[0] ?? null

    const url = `${controlPlaneUrl}/applications/${applicationId}/versions`
    try {
      const { statusCode, body } = await request(url, { method: 'GET' })
      if (statusCode !== 200) {
        await body.dump()
        app.log.warn({ applicationId, statusCode }, 'Failed to get application versions for autoscaler dashboard')
        return controllers[0]
      }

      const { versions } = await body.json()
      const controller = findActiveController(controllers, versions)
      if (controller) return controller

      app.log.warn({ applicationId }, 'No active version controller found for autoscaler dashboard')
    } catch (err) {
      app.log.warn({ err, applicationId }, 'Failed to get application versions for autoscaler dashboard')
    }

    return controllers[0]
  })

  app.decorate('getAllControllers', async () => {
    return app.platformatic.entities.controller.find({
      orderBy: [{ field: 'createdAt', direction: 'desc' }]
    })
  })

  app.decorate('getControllerById', async (applicationId, controllerId) => {
    const controllers = await app.platformatic.entities.controller.find({
      where: {
        applicationId: { eq: applicationId },
        controllerId: { eq: controllerId }
      },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 1
    })
    return controllers.length === 1 ? controllers[0] : null
  })

  app.decorate('getControllerByDeploymentId', async (applicationId, deploymentId) => {
    const controllers = await app.platformatic.entities.controller.find({
      where: {
        applicationId: { eq: applicationId },
        deploymentId: { eq: deploymentId }
      },
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
      limit: 1
    })
    return controllers.length === 1 ? controllers[0] : null
  })

  app.decorate('getApplicationControllerForVersion', async (applicationId, versionLabel) => {
    const encodedApplicationId = encodeURIComponent(applicationId)
    const encodedVersionLabel = encodeURIComponent(versionLabel)
    const url = `${controlPlaneUrl}/applications/${encodedApplicationId}/versions/${encodedVersionLabel}`

    let version
    try {
      const { statusCode, body } = await request(url, { method: 'GET' })
      if (statusCode === 404) {
        await body.dump()
        throw new errors.VERSION_NOT_FOUND(versionLabel, applicationId)
      }
      if (statusCode !== 200) {
        await body.dump()
        throw new errors.VERSION_LOOKUP_FAILED(versionLabel, applicationId)
      }
      const payload = await body.json()
      version = payload.version
    } catch (err) {
      if (
        err instanceof errors.VERSION_NOT_FOUND ||
        err instanceof errors.VERSION_LOOKUP_FAILED
      ) throw err
      app.log.warn({ err, applicationId, versionLabel }, 'Failed to get application version for autoscaler dashboard')
      throw new errors.VERSION_LOOKUP_FAILED(versionLabel, applicationId)
    }

    if (!version?.deploymentId) {
      throw new errors.VERSION_CONTROLLER_NOT_FOUND(versionLabel, applicationId)
    }
    const controller = await app.getControllerByDeploymentId(applicationId, version.deploymentId)
    if (!controller) {
      throw new errors.VERSION_CONTROLLER_NOT_FOUND(versionLabel, applicationId)
    }
    return controller
  })

  app.decorate('getDashboardController', async (applicationId, versionLabel) => {
    const controller = versionLabel
      ? await app.getApplicationControllerForVersion(applicationId, versionLabel)
      : await app.getActiveApplicationController(applicationId)
    if (!controller) throw new errors.APPLICATION_CONTROLLER_NOT_FOUND(applicationId)
    return controller
  })

  // The replica updates in progress here, by provider controller: { superseded, done }. Each one
  // waits for the one before it, as machinist aborts a request for a controller when a newer one
  // comes (and the older decision would fail). With Durable Objects a scale down takes a while, see
  // scaleDown(), and a newer decision for the controller can come meanwhile: a higher minimum, or
  // load. The newer one wins: a scale down still preparing stops, resumes the pods it drained and
  // writes nothing, a decision still waiting is dropped, and the newer one runs after them.
  //
  // This holds for the decisions taken by this process, which is the leader for all the scaling but the one of a
  // scale configuration saved through another replica of ICC: see docs/durable-objects.md for what is not covered.
  const replicaUpdatesByControllerKey = new Map()

  // Lowers the count of a controller. With Durable Objects the pods to remove are chosen and drained first, the
  // provider is told to remove those, and the ones which stay are resumed: see plugins/durable-objects.js. Whatever
  // fails in that, the count is lowered as without Durable Objects. Returns false when a newer decision superseded
  // this one, and the count was not changed.
  async function scaleDown (applicationId, controller, replicas, current) {
    let prepared = null

    try {
      // The plugin is optional: without it the count is lowered as without Durable Objects
      if (app.hasDecorator('prepareDurableObjectsScaleDown')) {
        prepared = await app.prepareDurableObjectsScaleDown(applicationId, controller, replicas, () => current.superseded)
      }
    } catch (err) {
      app.log.warn({ err, applicationId, controllerId: controller.controllerId }, 'Cannot drain the Durable Objects of the pods to remove')
    }

    if (current.superseded) {
      if (prepared) {
        await app.abortDurableObjectsScaleDown(prepared)
      }

      return false
    }

    let answer

    try {
      answer = await app.machinist.updateController(
        controller.controllerId,
        controller.namespace,
        replicas,
        controller.providerMetadata ?? {},
        prepared?.remove.length > 0 ? { remove: prepared.remove } : {}
      )
    } catch (err) {
      if (prepared) {
        await app.abortDurableObjectsScaleDown(prepared)
      }

      throw err
    }

    if (prepared) {
      await app.settleDurableObjectsScaleDown(prepared, answer?.removal)
    }

    return true
  }

  app.decorate('updateControllerReplicas', async (applicationId, replicas, reason = null, controller = null, options = {}) => {
    controller = controller || await app.getApplicationController(applicationId)
    if (controller === null) {
      throw new errors.APPLICATION_CONTROLLER_NOT_FOUND(applicationId)
    }

    // Queued at once, with no wait before: a decision coming while this one waits supersedes it
    const controllerKey = `${controller.namespace}/${controller.controllerId}`
    const previousReplicaUpdate = replicaUpdatesByControllerKey.get(controllerKey)
    const replicaUpdate = { superseded: false, done: null }
    let finishReplicaUpdate
    replicaUpdate.done = new Promise(resolve => { finishReplicaUpdate = resolve })
    replicaUpdatesByControllerKey.set(controllerKey, replicaUpdate)

    let oldReplicas
    let replicasDiff

    try {
      // The update in progress can have changed the count: the controller is read again
      if (previousReplicaUpdate) {
        previousReplicaUpdate.superseded = true
        await previousReplicaUpdate.done

        if (replicaUpdate.superseded) {
          app.log.info(
            { applicationId, replicas },
            'The update was superseded by a newer decision, skipping update'
          )
          return
        }

        const rows = await app.platformatic.entities.controller.find({
          where: { id: { eq: controller.id } },
          limit: 1
        })
        controller = rows[0] ?? controller
      }

      oldReplicas = controller.replicas
      replicasDiff = replicas - oldReplicas

      if (replicasDiff === 0) {
        app.log.info({ applicationId, replicas }, 'No change in replicas, skipping update')
        return
      }

      // Apply scaling decision via the provider
      if (replicasDiff < 0) {
        if (!(await scaleDown(applicationId, controller, replicas, replicaUpdate))) {
          app.log.info({ applicationId, replicas }, 'The scale down was superseded by a newer decision, skipping update')
          return
        }
      } else {
        await app.machinist.updateController(
          controller.controllerId,
          controller.namespace,
          replicas,
          controller.providerMetadata ?? {}
        )
      }

      await app.platformatic.entities.controller.save({
        input: {
          id: controller.id,
          applicationId,
          replicas
        }
      })
    } finally {
      if (replicaUpdatesByControllerKey.get(controllerKey) === replicaUpdate) {
        replicaUpdatesByControllerKey.delete(controllerKey)
      }

      finishReplicaUpdate()
    }

    // Create scale event record
    const input = {
      applicationId,
      direction: replicasDiff > 0 ? 'up' : 'down',
      replicas,
      replicasDiff,
      reason
    }
    // Set by the v2 load-predictor algorithm on scale-up events
    if (options.triggerService && options.triggerMetric) {
      input.triggerService = options.triggerService
      input.triggerMetric = options.triggerMetric
    }

    const event = await app.platformatic.entities.scaleEvent.save({ input })

    app.log.info({
      scaleEvent: event
    }, 'Scale event created')

    // Record scaling activity
    await app.recordScalingActivity(applicationId, oldReplicas, replicas, replicasDiff > 0 ? 'up' : 'down', reason)

    return { scaleEvent: event }
  })
}, {
  name: 'controllers',
  dependencies: ['activities']
})
