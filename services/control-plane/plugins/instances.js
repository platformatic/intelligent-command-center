/// <reference path="../global.d.ts" />

'use strict'

const { setTimeout: sleep } = require('node:timers/promises')
const { request } = require('undici')
const fp = require('fastify-plugin')
const errors = require('./errors')
const { getK8sTokenAsync, k8sAuthHeadersAsync } = require('../lib/k8s-auth')
const { resolveActuation } = require('../lib/actuation')
const { deriveVersion, combineImageRef, isRoutableVersionLabel } = require('../lib/version')
const { unsupportedApplications } = require('../lib/deployment-context-support')

// Mint the deployment version for a machine from its combined `tag@digest` ref
// (see lib/version.js: changes iff the tag or the content digest changes). Every
// version-mint site funnels through here so they all resolve the SAME digest and
// cannot disagree -- deriving the tag on one path and the digest on another is
// what produced the version churn.
//
// Providers expose the digest as imageDigest. On Kubernetes it comes from
// status.imageID, which kubelet can write after the pod registers; ECS obtains it
// from DescribeTasks. `refetch` re-reads the machine while waiting for a delayed
// digest. Retry counts are env-tunable, chiefly so tests with static mocks can
// set PLT_DIGEST_RETRY_ATTEMPTS=0. Versioning by the tag alone is a logged last
// resort.
async function resolveMachineVersion (machine, refetch, logger) {
  const attempts = Number(process.env.PLT_DIGEST_RETRY_ATTEMPTS ?? 10)
  const delayMs = Number(process.env.PLT_DIGEST_RETRY_DELAY_MS ?? 300)
  let current = machine
  let ref = combineImageRef(current?.image, current?.imageDigest)
  if (refetch) {
    for (let attempt = 0; ref === null && attempt < attempts; attempt++) {
      await sleep(delayMs)
      current = await refetch().catch(() => current)
      ref = combineImageRef(current?.image, current?.imageDigest)
    }
  }
  if (ref === null) {
    logger?.warn({ image: machine?.image }, 'image digest unavailable after retries; versioning by tag only')
    ref = machine?.image
  }
  return deriveVersion(ref)
}

// The version a pod without a plt.dev/version label belongs to when its
// workload (Deployment, or ECS service) already carries a live version: the
// label of that version, or null when the workload carries none. The version
// registry is the source, so a pod of a workload rolled in place reports the
// version ICC kept rather than a fresh id derived from its own image.
async function resolveWorkloadVersion (app, namespace, machineDetails, ctx) {
  const appLabel = machineDetails?.labels?.['app.kubernetes.io/name']
  const controllerName = machineDetails?.controller?.name
  if (!appLabel || !controllerName || !app.findLiveWorkloadSharers) return null
  try {
    const { controller: live } = await app.findLiveWorkloadSharers({ appLabel, namespace, controllerName })
    if (live.length === 0) return null
    return (live.find(v => v.status === 'active') ?? live[0]).versionLabel
  } catch (err) {
    ctx.logger.error({ err, appLabel, controllerName }, 'failed to read the live version of the workload')
    return null
  }
}

async function registerWorkflowApp (appName, namespace, { workflowUrl, log, machineId, deploymentVersion, serviceName, servicePort, serviceHostname }) {
  if (!workflowUrl) return

  // Authenticate when there is an identity to authenticate with, rather than
  // giving up when there is not. A service account token is Kubernetes-only:
  // ECS has none, and the workflow service runs unauthenticated there, as the
  // rest of the internal control plane already does. Aborting here meant an ECS
  // workflow app was never registered and never received a handler -- silently,
  // since there is nothing obviously wrong with a missing token.
  const token = await getK8sTokenAsync()
  const headers = {
    'content-type': 'application/json',
    ...(token ? await k8sAuthHeadersAsync() : {})
  }

  // Create the application (idempotent: 201 if new, 200 if exists)
  const createRes = await request(`${workflowUrl}/api/v1/apps`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ appId: appName })
  })
  await createRes.body.dump()

  if (createRes.statusCode !== 201 && createRes.statusCode !== 200) {
    log.warn({ appName, statusCode: createRes.statusCode }, 'failed to register workflow app')
    return
  }

  // The binding maps a Kubernetes service account to the application, which is
  // what the workflow service verifies tokens against. Without a token there is
  // nothing to bind, and posting one anyway would fail and -- as it returns
  // early on failure -- take handler registration down with it.
  if (token) {
    const bindRes = await request(`${workflowUrl}/api/v1/apps/${encodeURIComponent(appName)}/k8s-binding`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ namespace, serviceAccount: 'default' })
    })
    await bindRes.body.dump()

    if (bindRes.statusCode !== 201) {
      log.warn({ appName, namespace, statusCode: bindRes.statusCode }, 'failed to create workflow k8s binding')
      return
    }
  }

  // Register queue handler so the workflow service can dispatch messages to this machine.
  // The address comes from the provider when it has one -- Cloud Map on ECS --
  // and falls back to the Kubernetes FQDN, which is a convention rather than
  // something machinist reports. The URL addresses the version's Service, not
  // an individual pod/task, so its registration identity must also be stable
  // across machine replacements. Keying a Service address by machineId
  // accumulates redundant handlers on every rollout. Namespace + deployment
  // version identifies the routable Service without pinning execution to any
  // replica, and keeps equal version labels in different namespaces distinct.
  // Expiring versions remain registered: Workflow removes their handlers only
  // when the version is explicitly expired.
  if (machineId && deploymentVersion && (serviceHostname || serviceName) && servicePort) {
    const host = serviceHostname || `${serviceName}.${namespace}.svc.cluster.local`
    const baseUrl = `http://${host}:${servicePort}`
    // What the handler is keyed by in the workflow service, as opposed to the
    // machine that happened to trigger this registration. Both are logged: the
    // handler id is what a `workflow_queue_handlers` row shows, and machineId is
    // the only way back to the pod or task that registered it.
    const handlerId = `${namespace}/${deploymentVersion}`
    const handlerRes = await request(`${workflowUrl}/api/v1/apps/${encodeURIComponent(appName)}/handlers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        machineId: handlerId,
        deploymentVersion,
        // This endpoint addresses the version's Service, not one replica. The
        // workflow service can therefore consolidate obsolete machine-scoped
        // rows without affecting handlers for other active/expiring versions.
        serviceScoped: true,
        endpoints: {
          workflow: `${baseUrl}/.well-known/workflow/v1/flow`,
          step: `${baseUrl}/.well-known/workflow/v1/step`,
          webhook: `${baseUrl}/.well-known/workflow/v1/webhook`
        }
      })
    })
    await handlerRes.body.dump()

    if (handlerRes.statusCode !== 201) {
      log.warn({ appName, handlerId, machineId, statusCode: handlerRes.statusCode }, 'failed to register workflow queue handler')
    } else {
      log.info({ appName, handlerId, machineId, deploymentVersion, baseUrl }, 'registered workflow queue handler')
    }
  }

  log.info({ appName, namespace }, 'registered workflow app with workflow service')
}

/** @param {import('fastify').FastifyInstance} app */
module.exports = fp(async function (app) {
  const enableCacheRecommendations = app.env.PLT_FEATURE_CACHE_RECOMMENDATIONS
  const scalerVersion = app.env.PLT_SCALER_ALGORITHM_VERSION
  const skewProtectionEnabled = app.env.PLT_FEATURE_SKEW_PROTECTION
  const workflowUrl = app.env.PLT_WORKFLOW_URL

  app.decorate('getInstanceByMachineId', async (machineId, namespace) => {
    const instances = await app.platformatic.entities.instance.find({
      where: {
        machineId: { eq: machineId },
        namespace: { eq: namespace }
      }
    })
    return instances.length === 1 ? instances[0] : null
  })

  app.decorate('getDeploymentInstances', async (deploymentId, ctx) => {
    const instances = await app.platformatic.entities.instance.find({
      where: { deploymentId: { eq: deploymentId } },
      tx: ctx?.tx
    })
    return instances
  })

  app.decorate('initApplicationInstance', async (
    applicationName,
    machineId,
    namespace,
    apiVersion,
    ctx,
    { buildDeploymentId = null } = {}
  ) => {
    let application = null
    let deployment = null
    // The deployment version ICC resolves (the plt.dev/version label, else a plt_ id
    // derived from the image -- see lib/version.js). Returned to the pod
    // so the runtime (e.g. Platformatic World) stamps queue messages with the same
    // version ICC registers handlers under. 'local' means no skew.
    let deploymentVersion = 'local'

    ctx.logger.debug({ machineId }, 'Getting application instance')

    // Check if machine already exists in database first
    const instance = await app.getInstanceByMachineId(machineId, namespace)
    if (instance !== null) {
      // Machine exists in DB, get application and deployment info
      ([application, deployment] = await Promise.all([
        app.getApplicationById(instance.applicationId),
        app.getDeploymentById(instance.deploymentId)
      ]))

      if (application === null) {
        throw new errors.ApplicationNotFound(instance.applicationId)
      }

      // If applicationName was provided in request, validate it matches DB
      if (applicationName && applicationName !== application.name) {
        throw new errors.MachineAssignedToDifferentApplication(
          instance.machineId,
          application.name
        )
      }

      // Get machine details to check image consistency
      const machineDetails = await app.machinist.getMachine(
        namespace,
        machineId,
        ctx
      )
      const { image: imageId } = machineDetails
      deploymentVersion = machineDetails.labels?.['plt.dev/version'] ||
        await resolveWorkloadVersion(app, namespace, machineDetails, ctx) ||
        await resolveMachineVersion(machineDetails, () => app.machinist.getMachine(namespace, machineId, ctx), ctx.logger) ||
        'local'

      if (imageId !== deployment.imageId) {
        throw new errors.MachineAssignedToDifferentImage(
          instance.machineId,
          deployment.imageId
        )
      }

      ctx.logger.debug({ instance }, 'Got app instance with the same machine id')
    } else {
      // Machine doesn't exist in DB, need to get machine details and resolve application name
      const machineDetails = await app.machinist.getMachine(
        namespace,
        machineId,
        ctx
      )
      const { image: imageId } = machineDetails

      // Detect version metadata from the provider-normalized labels. Kubernetes
      // reads pod labels; ECS reads task or parent-service tags into the same
      // shape. The version record is skew-independent, while provider-specific
      // routing is applied separately below only when its actuator exists.
      let versionMeta = null
      {
        const appLabel = machineDetails.labels?.['app.kubernetes.io/name']
        const versionLabel = machineDetails.labels?.['plt.dev/version']
        const hostnameLabel = machineDetails.labels?.['plt.dev/hostname']
        const pathLabel = machineDetails.labels?.['plt.dev/path']
        const workflowLabel = machineDetails.labels?.['plt.dev/workflow']
        const expirePolicyLabel = workflowLabel === 'true'
          ? 'workflow'
          : machineDetails.labels?.['plt.dev/expire-policy']

        if (appLabel) {
          // Version precedence, most authoritative first:
          //
          //   1. plt.dev/version -- the operator's (or the deployer's) explicit
          //      declaration. It wins, and it is their responsibility that it
          //      matches the id the image was built with; ICC verifies below and
          //      warns, but never overrides a declaration.
          //   2. the baked PLT_DEPLOYMENT_ID the pod reports -- a physical fact
          //      about the image, since its assets literally carry ?dpl=<that>.
          //      With no declaration this is the ONLY value query routing can
          //      match, so it must beat derivation.
          //   3. the digest-derived id (lib/version.js) -- nothing was declared
          //      and nothing was baked, so there is no ?dpl to match anyway and
          //      the version is correctly not query-capable.
          const effectiveVersionLabel = versionLabel ||
            buildDeploymentId ||
            await resolveMachineVersion(machineDetails, () => app.machinist.getMachine(namespace, machineId, ctx), ctx.logger)

          if (effectiveVersionLabel) {
            const controllerName = machineDetails.controller?.name
            // Resolve THIS workload's Service by the instance label (unique per
            // version) so coexisting versions each map to their own Service.
            // Filtering by app name alone returns every version's Service, and
            // services[0] would be arbitrary. Fall back to the version label, then
            // app name, for older/non-labeled workloads.
            const instanceLabel = machineDetails.labels?.['app.kubernetes.io/instance']
            const svcLabels = { 'app.kubernetes.io/name': appLabel }
            if (instanceLabel) svcLabels['app.kubernetes.io/instance'] = instanceLabel
            else if (versionLabel) svcLabels['plt.dev/version'] = versionLabel
            const services = await app.machinist.getServicesByLabels(
              namespace,
              svcLabels,
              ctx
            ).catch(err => {
              ctx.logger.error({ err }, 'Failed to get services for version detection')
              return []
            })
            const service = services[0]
            const serviceName = service?.name
            const servicePort = service?.ports?.[0]?.port
            // Carried through with the rest of the version metadata: the
            // workflow handler URL is built from it, and once name and port are
            // known the fallback lookup that would have found it never runs.
            const serviceHostname = service?.hostname

            if (serviceName && servicePort) {
              const pathPrefix = pathLabel || (hostnameLabel ? '/' : `/${appLabel}`)

              // An undeclared version whose workload already carries a live one
              // is a replica or an in-place rollout: a new image rolled into the
              // same Deployment. The pod joins that version rather than starting
              // a second one on the same Service, even when its image carries
              // the same baked id. registerVersion repeats the check under the
              // application lock and returns the label it settles on.
              const inPlaceLabel = versionLabel
                ? null
                : await resolveWorkloadVersion(app, namespace, machineDetails, ctx)
              const inPlace = inPlaceLabel != null

              versionMeta = {
                appLabel,
                versionLabel: inPlace ? inPlaceLabel : effectiveVersionLabel,
                controllerName,
                serviceName,
                servicePort,
                serviceHostname,
                pathPrefix,
                hostname: hostnameLabel || null,
                expirePolicy: expirePolicyLabel || 'http-traffic',
                autoVersioned: !versionLabel,
                inPlace
              }

              ctx.logger.info({
                appLabel, versionLabel: versionMeta.versionLabel, controllerName, serviceName, servicePort, pathPrefix, hostname: hostnameLabel, autoVersioned: !versionLabel, inPlace
              }, 'detected version metadata')
            }
          }
        }
      }

      // An explicit version must not silently fall back to image-based
      // registration while its Service has not appeared yet. That fallback can
      // create a false generation for a replica of an older live version.
      const declaredVersion = machineDetails.labels?.['plt.dev/version']
      const declaredApp = machineDetails.labels?.['app.kubernetes.io/name']
      if (skewProtectionEnabled && declaredVersion && declaredApp && !versionMeta) {
        throw new errors.VersionRegistrationUnavailable(declaredVersion, declaredApp)
      }

      // Resolve the deployment version once (label, else a derived plt_ id) for the response
      // to the pod and the workflow handler registration below.
      deploymentVersion = versionMeta?.versionLabel ||
        machineDetails.labels?.['plt.dev/version'] ||
        await resolveMachineVersion(machineDetails, () => app.machinist.getMachine(namespace, machineId, ctx), ctx.logger) ||
        'local'

      // Skew protection: use appLabel as ICC application name so versioned
      // and non-versioned deploys share the same ICC application record.
      if (versionMeta) {
        applicationName = versionMeta.appLabel
        ctx.logger.debug({ machineId, applicationName, method: 'version-meta' }, 'Using appLabel as application name')
      }

      // If applicationName is not provided, derive it from machine details
      if (!applicationName) {
        ctx.logger.debug({ machineId, namespace }, 'Application name not provided, fetching from machine details')
        applicationName = await app.getApplicationNameFromMachineDetails(machineDetails, machineId, ctx)
      } else {
        ctx.logger.debug({ machineId, applicationName, method: 'request-body' }, 'Application name provided in request body')
      }

      // Provider lookups happen before the generation lock. Registering this
      // older workload must still precede the new version's registration.
      let previousVersion = null
      if (versionMeta && app.registerVersion) {
        try {
          const machines = await app.machinist.getMachines(namespace, { 'app.kubernetes.io/name': versionMeta.appLabel }, ctx)
          const oldMachine = (machines || []).find(p => !p.labels?.['plt.dev/version'])
          if (oldMachine) {
            const oldVersionLabel = await resolveMachineVersion(oldMachine, () => app.machinist.getMachine(namespace, oldMachine.id, ctx), ctx.logger)
            const services = await app.machinist.getServicesByLabels(
              namespace, { 'app.kubernetes.io/name': versionMeta.appLabel }, ctx
            ).catch(err => {
              ctx.logger.error({ err }, 'Failed to get services for non-versioned detection')
              return []
            })
            const oldService = services.find(s => !s.labels?.['plt.dev/version'])
            if (oldMachine.controller?.name && oldService?.name && oldService.ports?.[0]?.port) {
              previousVersion = {
                machineId: oldMachine.id,
                versionLabel: oldVersionLabel,
                controllerName: oldMachine.controller.name,
                serviceName: oldService.name,
                servicePort: oldService.ports[0].port
              }
            }
          }
        } catch (err) {
          ctx.logger.error({ err }, 'Failed to detect pre-existing non-versioned deployment')
        }
      }

      const registerPreviousVersion = async (result, registrationCtx) => {
        if (!previousVersion) return
        try {
          const { appLabel, pathPrefix, hostname, expirePolicy } = versionMeta
          const existing = await app.platformatic.entities.versionRegistry.find({
            where: { appLabel: { eq: appLabel }, versionLabel: { eq: previousVersion.versionLabel } },
            tx: registrationCtx.tx
          })
          if (existing.length > 0) return

          const oldInstances = await app.platformatic.entities.instance.find({
            where: { machineId: { eq: previousVersion.machineId } },
            tx: registrationCtx.tx
          })
          const oldDeploymentId = oldInstances[0]?.deploymentId ?? result.deployment.id
          await app.registerVersion({
            applicationId: result.application.id,
            deploymentId: oldDeploymentId,
            appLabel,
            versionLabel: previousVersion.versionLabel,
            controllerName: previousVersion.controllerName,
            serviceName: previousVersion.serviceName,
            servicePort: previousVersion.servicePort,
            namespace,
            pathPrefix,
            hostname,
            expirePolicy,
            autoVersioned: true
          }, registrationCtx)
        } catch (err) {
          if (registrationCtx.tx) throw err
          registrationCtx.logger.error({ err }, 'Failed to auto-create version for non-versioned deployment')
        }
      }

      const registerCurrentVersion = async (result, registrationCtx) => {
        const policy = app.resolveSkewPolicy
          ? await app.resolveSkewPolicy(result.application.id, registrationCtx.tx)
          : null
        const routingEnabled = Boolean(app.applyHTTPRoute) &&
          policy?.enabled !== false &&
          resolveActuation(policy?.mode).routing === 'apply'
        const registered = await app.registerVersion({
          applicationId: result.application.id,
          deploymentId: result.deployment.id,
          appLabel: versionMeta.appLabel,
          versionLabel: versionMeta.versionLabel,
          controllerName: versionMeta.controllerName,
          serviceName: versionMeta.serviceName,
          servicePort: versionMeta.servicePort,
          namespace,
          pathPrefix: versionMeta.pathPrefix,
          hostname: versionMeta.hostname,
          expirePolicy: versionMeta.expirePolicy,
          buildDeploymentId,
          autoVersioned: versionMeta.autoVersioned,
          inPlace: versionMeta.inPlace,
          ready: routingEnabled ? machineDetails.ready : true,
          deferUntilRouted: routingEnabled
        }, registrationCtx)
        return { registered, routingEnabled }
      }

      const explicitVersion = versionMeta && !versionMeta.autoVersioned && app.registerVersion
      const result = await app.saveInstance(
        applicationName, imageId, machineId, namespace, ctx,
        explicitVersion
          ? {
              explicitVersion: versionMeta,
              onSaved: async (saved, registrationCtx) => {
                await registerPreviousVersion(saved, registrationCtx)
                return registerCurrentVersion(saved, registrationCtx)
              }
            }
          : undefined
      )

      if (result.isNewApplication) {
        await app.sendSuccessfulApplicationCreateActivity(
          result.application.id,
          result.application.name,
          ctx
        ).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send activity')
        })
        // create compliance rule
        await app.createComplianceRule(result.application.id, ctx)
          .catch((err) => {
            ctx.logger.error({ err }, 'Failed to create compliance rule')
          })

        // send notification to ui
        await app.emitUpdate('icc', {
          topic: 'ui-updates/applications',
          type: 'application-created',
          data: {
            applicationId: result.application.id,
            applicationName: result.application.name
          }
        }).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send notification to ui')
        })
      }

      if (result.isRestoredApplication) {
        await app.sendSuccessfulApplicationRestoreActivity(
          result.application.id,
          result.application.name,
          ctx
        ).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send activity')
        })

        await app.emitUpdate('icc', {
          topic: 'ui-updates/applications',
          type: 'application-restored',
          data: {
            applicationId: result.application.id,
            applicationName: result.application.name
          }
        }).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send notification to ui')
        })
      }

      // Register workflow apps with the workflow service (idempotent, safe to call on every machine).
      // A versioned pod registers once its version is recorded, under the label
      // the locked registration settled on: that registration can fold the pod
      // into the live version of its workload. Every other pod registers here.
      const isWorkflowApp = machineDetails.labels?.['plt.dev/workflow'] === 'true'
      const registerWorkflow = async () => {
        // For versioned deploys use version metadata; for non-versioned look up service directly
        let svcName = versionMeta?.serviceName
        let svcPort = versionMeta?.servicePort
        // Where the service actually answers, when the provider knows: Cloud Map
        // on ECS. Kubernetes does not report one, since its cluster DNS name is
        // derivable from the service name and namespace.
        let svcHostname = versionMeta?.serviceHostname
        // Same version ICC returns to the pod (see deploymentVersion above), so the
        // workflow run and the pod's queue stamps share one value.
        const depVersion = deploymentVersion

        if (!svcName || !svcPort) {
          const appLabel = machineDetails.labels?.['app.kubernetes.io/name']
          if (appLabel) {
            const services = await app.machinist.getServicesByLabels(
              namespace,
              { 'app.kubernetes.io/name': appLabel },
              ctx
            ).catch(err => {
              ctx.logger.error({ err }, 'Failed to get services for workflow handler')
              return []
            })
            const service = services[0]
            svcName = service?.name
            svcPort = service?.ports?.[0]?.port
            svcHostname = service?.hostname
          }
        }

        await registerWorkflowApp(applicationName, namespace, {
          workflowUrl,
          log: ctx.logger,
          machineId,
          deploymentVersion: depVersion,
          serviceName: svcName,
          servicePort: svcPort,
          serviceHostname: svcHostname
        }).catch((err) => {
          ctx.logger.error({ err, applicationName }, 'Failed to register workflow app')
        })
      }
      if (isWorkflowApp && !(versionMeta && app.registerVersion)) {
        await registerWorkflow()
      }

      if (result.isNewDeployment) {
        await ctx.req.scaler.saveMachineController({
          applicationId: result.application.id,
          deploymentId: result.deployment.id,
          namespace,
          machineId
        }).catch((err) => {
          ctx.logger.error({ err }, 'Failed to save machine controller')
        })

        await app.sendSuccessfulApplicationDeployActivity(
          result.application.id,
          result.application.name,
          result.deployment.imageId,
          ctx
        ).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send activity')
        })
      }

      await app.machinist.setMachineLabels(
        namespace,
        machineId,
        {
          'platformatic.dev/monitor': 'prometheus',
          'platformatic.dev/application-id': result.application.id,
          'platformatic.dev/deployment-id': result.deployment.id
        },
        ctx
      ).catch((err) => {
        ctx.logger.error({ err }, 'Failed to set machine labels')
      })

      // Skew protection: persist the version and apply provider-specific routing.
      if (versionMeta && app.registerVersion) {
        const { appLabel, pathPrefix, hostname } = versionMeta
        // Reassigned below if registration resolves the pod onto a different
        // version than the one detected (an in-place rollout it raced).
        let { versionLabel } = versionMeta
        if (!explicitVersion) await registerPreviousVersion(result, ctx)

        // A version can only be pinned by `?dpl` if it was BUILT with its own
        // version label as PLT_DEPLOYMENT_ID. Because the baked id now beats
        // derivation, this can only fire when an explicit declaration (deploy
        // body `version`, or the plt.dev/version label) named something else and
        // won -- i.e. the caller broke the invariant it owns. ICC does not
        // override a declaration, so it reports instead.
        //
        // Worth surfacing in EVERY mode: while the cluster routes by cookie the
        // mismatch is invisible, since nothing reads the query string, and it
        // then silently drops all pinning the day the cluster switches to query.
        if (buildDeploymentId && buildDeploymentId !== versionLabel) {
          ctx.logger.warn({
            appLabel,
            versionLabel,
            buildDeploymentId
          }, 'the declared version differs from the deployment id this image was built with; this version cannot be pinned by query string')
        }

        // Not rejected: the workload is already running by the time ICC observes
        // it, so there is nothing to refuse. Query routing would silently skip
        // this version, hence the warning.
        if (!isRoutableVersionLabel(versionLabel)) {
          ctx.logger.warn({
            appLabel,
            versionLabel
          }, 'version label is not URL-safe or exceeds 63 characters; this version cannot be pinned by query string')
        }

        const { registered, routingEnabled } = result.registeredVersion ??
          await registerCurrentVersion(result, ctx)

        // Registration may have folded the pod into the live version of its
        // workload; the rest of this flow, and the version returned to the pod,
        // follow that label.
        if (registered.versionLabel && registered.versionLabel !== versionLabel) {
          versionLabel = registered.versionLabel
          deploymentVersion = versionLabel
        }

        if (isWorkflowApp) await registerWorkflow()

        // Cutover, in the same order promote and approve use: apply the route the
        // application should have once this version is active, then confirm it.
        // The desired route is computed rather than taken from registerVersion's
        // result, because the version is deliberately still pending-apply here --
        // that result describes the state before the cutover, which for a first
        // version has no active version at all.
        //
        // Only a version that is actually on its way to becoming active may pull
        // the route over. Everything else -- a staged version awaiting approval,
        // a second replica of one, a restarted draining pod -- must leave the
        // live route alone, because getDesiredRouting names whatever label it is
        // given as production regardless of that label's status.
        const cutoverEligible = registered.targetStatus === 'pending-apply' &&
          machineDetails.ready !== false

        if (routingEnabled) {
          if (cutoverEligible && app.getDesiredRouting) {
            // Route first, confirm second: activating before the route exists
            // would strand the version, since `active` is not polled for retry.
            const desired = await app.getDesiredRouting(appLabel, versionLabel)
            if (desired.productionVersion) {
              try {
                await app.applyHTTPRoute({
                  appName: appLabel,
                  namespace,
                  pathPrefix,
                  hostname,
                  productionVersion: desired.productionVersion,
                  drainingVersions: desired.drainingVersions,
                  stagedVersions: desired.stagedVersions,
                  routingGeneration: desired.routingGeneration,
                  applicationId: result.application.id
                }, ctx)

                await app.confirmActivation(appLabel, versionLabel, ctx)
              } catch (err) {
                // Registration itself must not fail: the pod is up and has to be
                // recorded. The version stays pending-apply, so the checker
                // retries the whole cutover.
                ctx.logger.error({
                  err, appLabel, versionLabel, namespace
                }, 'failed to apply HTTPRoute during registration; version left pending-apply to retry')
              }
            }
          } else if (registered.activeVersion) {
            // Not a cutover: refresh the live route around the version that is
            // actually serving. Its routing metadata comes from the ACTIVE
            // version, not from the pod that happens to be registering -- a
            // staged version may carry a different hostname or path, and using
            // it here would change the live route before anyone approved it.
            const live = app.getActiveRouting ? await app.getActiveRouting(appLabel) : null
            await app.applyHTTPRoute({
              appName: appLabel,
              namespace: live?.namespace ?? namespace,
              pathPrefix: live?.pathPrefix ?? pathPrefix,
              hostname: live?.hostname ?? null,
              productionVersion: registered.activeVersion,
              routingGeneration: registered.routingGeneration,
              drainingVersions: registered.drainingVersions,
              stagedVersions: registered.stagedVersions,
              applicationId: result.application.id
            }, ctx).catch(err => {
              ctx.logger.error({
                err, appLabel, versionLabel, namespace, targetStatus: registered.targetStatus
              }, 'failed to refresh HTTPRoute on registration; the live route may be stale')
            })
          }
        }
      }

      application = result.application
      deployment = result.deployment
    }

    const [config, httpCacheClientOpts, machinePorts] = await Promise.all([
      app.getWattproConfig(application, ctx),
      app.getValkeyClientOpts(application.id, ctx),
      app.machinist.getMachinePorts(namespace, machineId, ctx).catch(err => {
        ctx.logger.warn({ err }, 'cannot get the ports routed to the machine')
        return null
      })
    ])

    const httpCache = { clientOpts: httpCacheClientOpts }
    const iccServices = app.getICCServicesConfigs(apiVersion)

    const enableOpenTelemetry = enableCacheRecommendations ?? false
    const enableSlicerInterceptor = enableCacheRecommendations ?? false
    const enableTrafficInterceptor = enableCacheRecommendations ?? false

    const scaler = {
      version: scalerVersion
    }

    // The pods of a version learn whether it is staged before starting: the
    // context of the deployment, which watt-extra gives to their applications
    // as it is, see durable-objects.js
    const context = app.deploymentContext
      ? await app.deploymentContext(deployment).catch(err => {
        ctx.logger.error({ err }, 'cannot resolve the context of the deployment of the version')
        return null
      })
      : null

    const applicationInstance = {
      application,
      deploymentVersion,
      config,
      scaler,
      httpCache,
      iccServices,
      enableOpenTelemetry,
      enableSlicerInterceptor,
      enableTrafficInterceptor,
      ...(context ? { context } : {}),
      // For a watt-extra which predates the context
      ...(app.legacyDurableObjects?.(context) ? { durableObjects: app.legacyDurableObjects(context) } : {})
    }
    if (machinePorts) {
      applicationInstance.ports = machinePorts
    }
    return applicationInstance
  })

  app.decorate('saveInstance', async (
    applicationName,
    imageId,
    machineId,
    namespace,
    ctx,
    { explicitVersion, onSaved } = {}
  ) => {
    const { entities, sql } = app.platformatic

    ctx.logger.debug('Saving a new application instance')

    let transactionCtx
    const result = await app.getGenerationLockTx(async (tx) => {
      ctx = { ...ctx, tx }
      transactionCtx = ctx

      let isNewApplication = false
      let isNewDeployment = false
      let isRestoredApplication = false

      let [application, generation] = await Promise.all([
        app.getApplicationByNameIncludeDeleted(applicationName, ctx),
        app.getLatestGeneration(ctx)
      ])

      if (application !== null && application.deleted) {
        await app.restoreApplication(application.id, ctx)
        application = { ...application, deleted: false, deletedAt: null }
        isRestoredApplication = true
      }

      let deployment = null

      if (explicitVersion) {
        // The generation lock serializes first replicas; the application lock
        // also serializes this lookup with version expiry and registration.
        await tx.query(sql`SELECT pg_advisory_xact_lock(hashtext(${applicationName}))`)

        const versions = await entities.versionRegistry.find({
          where: {
            appLabel: { eq: applicationName },
            versionLabel: { eq: explicitVersion.versionLabel }
          },
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 100,
          tx
        })
        const live = versions.find(v => v.status !== 'expired')
        if (!live && versions.length > 0) {
          throw new errors.VersionLabelExpired(explicitVersion.versionLabel, applicationName)
        }
        if (live && (live.controllerName !== explicitVersion.controllerName || live.namespace !== namespace)) {
          throw new errors.VersionDeploymentMismatch(explicitVersion.versionLabel, applicationName)
        }
        if (live?.deploymentId) {
          deployment = await app.getDeploymentById(live.deploymentId, ctx)
          if (!deployment) throw new errors.DeploymentNotFound(live.deploymentId)
          if (deployment.applicationId !== application.id ||
            deployment.namespace !== namespace ||
            deployment.imageId !== imageId) {
            throw new errors.VersionDeploymentMismatch(explicitVersion.versionLabel, applicationName)
          }
        }
      } else if (application !== null && generation !== null) {
        deployment = await app.getDeploymentByImageId(
          generation.id,
          application.id,
          imageId,
          ctx
        )
      }

      if (application === null) {
        isNewApplication = true
        application = await app.saveApplication(applicationName, ctx)
      }

      if (deployment === null) {
        isNewDeployment = true
        await app.createGeneration(async (newGeneration) => {
          deployment = await entities.deployment.save({
            input: {
              applicationId: application.id,
              applicationStateId: null,
              namespace,
              imageId,
              status: 'starting'
            },
            tx: ctx?.tx
          })
          generation = newGeneration
        }, ctx)

        await app.emitUpdate('icc', {
          topic: 'ui-updates/applications',
          type: 'deployment-created',
          data: {
            deploymentId: deployment.id,
            applicationId: application.id
          }
        }).catch((err) => {
          ctx.logger.error({ err }, 'Failed to send notification to ui')
        })
      }

      const instance = await entities.instance.save({
        input: {
          deploymentId: deployment.id,
          applicationId: application.id,
          machineId,
          namespace,
          status: 'starting'
        },
        tx
      })

      const saved = {
        isNewApplication,
        isNewDeployment,
        isRestoredApplication,
        application,
        generation,
        deployment,
        instance
      }
      if (onSaved) saved.registeredVersion = await onSaved(saved, ctx)
      return saved
    }, ctx)

    if (transactionCtx?.__afterCommit) {
      await app.flushVersionNotifications(transactionCtx)
    }
    return result
  })

  app.decorate('saveApplicationInstanceStatus', async (instance, status, ctx) => {
    if (instance.status === status) return

    ctx.logger.debug({ status }, 'Saving app instance status')

    const deployment = await app.getDeploymentById(instance.deploymentId)
    if (deployment === null) {
      throw new errors.DeploymentNotFound(instance.deploymentId)
    }

    const { entities, db } = app.platformatic

    await db.tx(async (tx) => {
      ctx = { ...ctx, tx }

      const updatedInstance = await entities.instance.save({
        input: { id: instance.id, status },
        tx
      })
      ctx.logger.debug(
        { instance: updatedInstance },
        'Saved app instance with a new status'
      )

      await app.updateDeploymentStatus(deployment, ctx)
    })
  })

  app.decorate('saveApplicationInstanceState', async (instance, state, ctx) => {
    ctx.logger.debug({ state }, 'Saving app instance state')

    // The image of the pod cannot start a staged version staged: it is told here, for every pod which reports, since
    // by now the pod runs, and receives Durable Objects whatever its version is
    if (app.env.PLT_FEATURE_SKEW_PROTECTION) {
      const unsupported = unsupportedApplications(state, app.env.PLT_SKEW_MIN_LAVORATORE_VERSION)

      if (unsupported.length > 0) {
        ctx.logger.error({ instanceId: instance.id, deploymentId: instance.deploymentId, applications: unsupported, minimum: app.env.PLT_SKEW_MIN_LAVORATORE_VERSION }, 'The Lavoratore applications of this pod do not read the context of the deployment its Watt-extra gives them: a staged version of this image starts as an active one, and receives Durable Objects before its approval. Upgrade Lavoratore in the image.')
      }
    }

    const deployment = await app.getDeploymentById(instance.deploymentId)
    if (deployment === null) {
      throw new errors.DeploymentNotFound(instance.deploymentId)
    }

    if (deployment.applicationStateId !== null) {
      ctx.logger.debug('Deployment already has an application state')
      return
    }

    const {
      metadata: runtimeMetadata,
      services: servicesMetadata
    } = state

    const services = []
    for (const serviceMetadata of servicesMetadata) {
      const state = {
        id: serviceMetadata.id,
        type: serviceMetadata.type,
        version: serviceMetadata.version,
        entrypoint: serviceMetadata.entrypoint
      }
      if (serviceMetadata.minWorkers) {
        state.minWorkers = serviceMetadata.minWorkers
      }
      if (serviceMetadata.maxWorkers) {
        state.maxWorkers = serviceMetadata.maxWorkers
      }
      if (serviceMetadata.workers) {
        state.workers = serviceMetadata.workers
      }
      services.push(state)
    }

    const { entities } = app.platformatic

    await app.platformatic.db.tx(async (tx) => {
      const applicationState = await entities.applicationState.save({
        input: {
          applicationId: deployment.applicationId,
          pltVersion: runtimeMetadata.platformaticVersion,
          state: JSON.stringify({ services })
        },
        tx
      })

      ctx.logger.debug({ applicationState }, 'Saved application state')

      await entities.deployment.save({
        input: {
          id: deployment.id,
          applicationStateId: applicationState.id
        },
        tx
      })

      await app.emitUpdate('icc', {
        topic: 'ui-updates/applications',
        type: 'application-state-created',
        data: {
          applicationStateId: applicationState.id,
          state: applicationState.state,
          applicationId: deployment.applicationId
        }
      }).catch((err) => {
        ctx.logger.error({ err }, 'Failed to send notification to ui')
      })
    })
  })

  app.decorate('getICCServicesConfigs', (apiVersion = 'v2') => {
    const { iccServicesUrls } = app
    const iccServicesConfigs = {}

    for (const [name, url] of Object.entries(iccServicesUrls)) {
      // Handle traffic inspector naming based on API version
      if (name === 'trafficInspector') {
        if (apiVersion === 'v2') {
          // For v2, use 'trafficante' as the key name
          iccServicesConfigs.trafficante = { url }
        } else {
          // For v3, use 'trafficInspector' as the key name
          iccServicesConfigs[name] = { url }
        }
      } else {
        iccServicesConfigs[name] = { url }
      }
    }
    return iccServicesConfigs
  })

  app.decorate('getApplicationNameFromMachineDetails', async (machineDetails, machineId, ctx) => {
    ctx.logger.debug({ machineId }, 'Getting application name from machine details')

    // Try to get application name from the controller (Deployment/StatefulSet/Service/etc.)
    if (machineDetails.controller && machineDetails.controller.name) {
      const controller = machineDetails.controller
      ctx.logger.debug({
        machineId,
        controllerName: controller.name,
        hasLabels: !!controller.metadata?.labels
      }, 'Found controller in machine details')

      // Use the controller name directly as the application name
      return controller.name
    } else {
      ctx.logger.debug({ machineId }, 'No controller found in machine details')
    }

    ctx.logger.warn({ machineId }, 'Could not determine application name from machine metadata')
    throw new errors.ApplicationNameNotFound(machineId)
  })
}, {
  name: 'instances',
  dependencies: ['env', 'cache']
})

// Exposed for tests: the Kubernetes assumptions in here are the reason an ECS
// workflow app was never registered, and that is worth pinning directly rather
// than through the whole instance-registration route.
module.exports.registerWorkflowApp = registerWorkflowApp
