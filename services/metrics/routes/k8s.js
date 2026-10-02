'use strict'

const { getAppK8SMetrics, getAppRPSMetrics, getInfraK8SMetrics, getVersionRPSMetrics } = require('../lib/k8s')
const { getVersionInstance } = require('../lib/control-plane')
const { createVersionSelector } = require('../lib/version-selector')
const { checkAppIdParam, assertCanReadAllApplications } = require('../lib/access')

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  const selectVersion = createVersionSelector({ provider: app.env.PLT_MACHINIST_PROVIDER, log: app.log })

  app.addHook('preHandler', checkAppIdParam)

  app.get('/kubernetes/apps/:appId', {
    handler: async (req) => {
      const { appId } = req.params
      const { versionLabel } = req.query
      // Resolve the version id to its workload instance (app.kubernetes.io/instance);
      // null -> whole-app metrics.
      const instance = await getVersionInstance(req.controlPlane, appId, versionLabel, app.log)
      app.log.info({ appId, versionLabel, instance }, 'Getting K8s metrics')
      return getAppK8SMetrics(appId, instance)
    }
  })

  app.get('/kubernetes/apps/:appId/rps', {
    handler: async (req) => {
      const { appId } = req.params
      const rps = await getAppRPSMetrics(appId)
      return { rps }
    }
  })

  // Legacy Kubernetes endpoint: `:instance` IS the workload
  // (`app.kubernetes.io/instance`), joined through kube-state-metrics, and
  // `applicationId` is an optional extra filter. Kept at its original contract
  // for existing callers; current ICC uses the provider-aware /versions route
  // below, which resolves a version label to whichever selector its provider
  // supports.
  app.get('/kubernetes/instances/:instance/rps', {
    schema: {
      params: {
        type: 'object',
        properties: {
          instance: { type: 'string' }
        },
        required: ['instance']
      },
      querystring: {
        type: 'object',
        properties: {
          window: { type: 'string' },
          applicationId: { type: 'string' }
        },
        required: ['window']
      },
      response: {
        200: {
          type: 'object',
          properties: {
            rps: { type: 'number' }
          },
          required: ['rps'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const { instance } = req.params
      const { applicationId, window: timeWindow } = req.query
      // Without an application the workload may belong to any application.
      if (applicationId) {
        req.assertCan('app:read', applicationId)
      } else {
        assertCanReadAllApplications(req)
      }
      const rps = await getVersionRPSMetrics({ applicationId, instance, timeWindow })
      return { rps }
    }
  })

  // Provider-aware per-version RPS: the caller passes a version LABEL and the
  // selector decides how to select it (workload join on Kubernetes, the
  // watt-extra deploymentVersion label elsewhere). The draining checker reads
  // this, and an empty result here reads as 0 rps and expires the version, so it
  // must never filter on a label the application does not emit.
  app.get('/versions/:versionLabel/rps', {
    schema: {
      params: {
        type: 'object',
        properties: { versionLabel: { type: 'string' } },
        required: ['versionLabel']
      },
      querystring: {
        type: 'object',
        properties: {
          window: { type: 'string' },
          applicationId: { type: 'string' }
        },
        required: ['window', 'applicationId']
      },
      response: {
        200: {
          type: 'object',
          properties: { rps: { type: 'number' } },
          required: ['rps'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const { versionLabel } = req.params
      const { applicationId, window: timeWindow } = req.query
      req.assertCan('app:read', applicationId)
      const selection = await selectVersion(req.controlPlane, applicationId, versionLabel)
      app.log.info({ applicationId, versionLabel, ...selection }, 'Getting version RPS')
      const rps = await getVersionRPSMetrics({ applicationId, ...selection, timeWindow })
      return { rps }
    }
  })

  app.get('/kubernetes/infra', {
    handler: async (req) => {
      assertCanReadAllApplications(req)
      app.log.info('Getting infra K8s metrics')
      return getInfraK8SMetrics()
    }
  })
}
