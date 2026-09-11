/// <reference path="../global.d.ts" />

'use strict'

const fp = require('fastify-plugin')
const { request } = require('undici')
const errors = require('../lib/errors')
const { findActiveController } = require('../lib/active-controller')

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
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

    const url = `${app.env.PLT_CONTROL_PLANE_URL.replace(/\/+$/, '')}/applications/${applicationId}/versions`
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

  app.decorate('updateControllerReplicas', async (applicationId, replicas, reason = null, controller = null, options = {}) => {
    controller = controller || await app.getApplicationController(applicationId)
    if (controller === null) {
      throw new errors.APPLICATION_CONTROLLER_NOT_FOUND(applicationId)
    }

    const oldReplicas = controller.replicas
    const replicasDiff = replicas - oldReplicas

    if (replicasDiff === 0) {
      app.log.info({ applicationId, replicas }, 'No change in replicas, skipping update')
      return
    }

    // Apply scaling decision via the provider
    await app.machinist.updateController(
      controller.controllerId,
      controller.namespace,
      replicas,
      controller.providerMetadata ?? {}
    )

    await app.platformatic.entities.controller.save({
      input: {
        id: controller.id,
        applicationId,
        replicas
      }
    })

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
