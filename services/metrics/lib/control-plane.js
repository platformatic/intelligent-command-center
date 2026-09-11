'use strict'

// The newest deployment is not always usable: a version that is still
// pending-apply (registered, task not yet reporting) has no application state
// yet, so its applicationStateId is null and the state lookup would fail with
// a 500 for the whole transition window. Page backwards until finding the
// newest deployment that has a state; fall back to the newest one when none has.
const DEPLOYMENTS_PAGE_SIZE = 5

async function getDeployment (controlPlane, appId, logger) {
  let offset = 0
  let newestDeployment
  let deployment

  do {
    const deployments = await controlPlane.getDeployments({
      'where.applicationId.eq': appId,
      'orderby.createdAt': 'desc',
      limit: DEPLOYMENTS_PAGE_SIZE,
      offset
    })
    newestDeployment ??= deployments[0]
    deployment = deployments.find((d) => d.applicationStateId)
    if (deployment || deployments.length < DEPLOYMENTS_PAGE_SIZE) break
    offset += DEPLOYMENTS_PAGE_SIZE
  } while (!deployment)

  deployment ??= newestDeployment
  logger.info({ appId, deployment }, 'Deployment found')

  return deployment
}

const getEntrypoint = async (controlPlane, appId, logger) => {
  const deployment = await getDeployment(controlPlane, appId, logger)
  if (!deployment) {
    logger.error({ appId }, 'No deployment found')
    throw new Error(`No deployment found for application ${appId}`)
  }
  const { applicationStateId } = deployment
  if (!applicationStateId) {
    logger.warn({ appId, deploymentId: deployment.id }, 'Deployment has no application state yet')
    throw new Error(`No application state found for application ${appId}`)
  }
  const applicationState = await controlPlane.getApplicationStateById({ id: applicationStateId })
  if (!applicationState) {
    logger.error({ appId }, 'No application state found')
    throw new Error(`No application state found for application ${appId}`)
  }

  const { state } = applicationState
  const { services } = state

  let entrypoint = null
  for (const service of services) {
    if (service.entrypoint) {
      entrypoint = service.id
      break
    }
  }
  return entrypoint
}

// Resolve a version's workload instance name (app.kubernetes.io/instance = the
// registry controllerName) from its version id. Metrics filter by that label
// because kube-state-metrics does not expose plt.dev/version, and image-derived
// deploys have no version label at all. Returns null (no filter) when the version
// is unknown so metrics degrade to whole-app rather than empty.
async function getVersionInstance (controlPlane, appId, versionLabel, logger, provider = 'k8s') {
  if (!versionLabel) return null

  if (provider === 'ecs') {
    // Watt-Extra adds ICC's resolved deployment version directly to application
    // metrics as `deploymentVersion`, so ECS filters on that label and does not
    // need a Kubernetes controller name or kube-state-metrics join.
    return null
  }

  try {
    const { versions } = await controlPlane.getApplicationVersions({ id: appId })
    const version = (versions ?? []).find(v => v.versionLabel === versionLabel)
    return version?.controllerName ?? null
  } catch (err) {
    logger?.warn({ err, appId, versionLabel }, 'failed to resolve version instance for metrics')
    return null
  }
}

module.exports = {
  getDeployment,
  getEntrypoint,
  getVersionInstance
}
