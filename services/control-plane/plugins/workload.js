'use strict'

const fp = require('fastify-plugin')
const { buildWorkloadSpec, buildDeployment, buildService, buildPullSecret, resourceName } = require('../lib/deployment-builder')
const { planStep } = require('../lib/actuation')
const { ecsName } = require('../lib/ecs-name')

/**
 * Workload actuator: the ICC-owned counterpart to the gateway (routing)
 * actuator. `applyWorkload` applies a provider-specific workload through
 * Machinist; `planWorkload` returns its structured intent. The explicit deploy
 * and plan endpoints call them respectively in every mode, while lifecycle code
 * selects one through the mode's workload slot. The lifecycle layer never
 * touches Machinist directly.
 *
 * @param {import('fastify').FastifyInstance} app
 */
module.exports = fp(async function (app) {
  // Not skew-gated: the workload actuator serves explicit deploy and planning
  // requests as well as mode-driven lifecycle actions. Routing stays skew-only.
  // Kubernetes renders a Deployment, Service and optional image-pull Secret;
  // other providers consume the neutral workload spec below.
  function buildWorkload (opts) {
    const workload = {
      // workflowUrl injects PLT_WORLD_SERVICE_URL into workflow apps, as the
      // neutral spec does for the other providers.
      deployment: buildDeployment({ ...opts, workflowUrl: app.env.PLT_WORKFLOW_URL }),
      service: buildService(opts)
    }
    const pullSecret = buildPullSecret(opts)
    if (pullSecret) workload.pullSecret = pullSecret
    return workload
  }
  app.decorate('buildWorkload', buildWorkload)

  // The name the provider will actually give this workload. ECS rejects the dots
  // a semantic version label produces, so it normalises them -- and anything
  // that later refers to the workload by name, such as a route plan's backend,
  // has to use the same value or it names a service that does not exist.
  app.decorate('workloadName', (opts) => {
    const name = resourceName(opts.appName, opts.version, opts.image)
    return (app.machinist.provider ?? 'k8s') === 'k8s' ? name : ecsName(name)
  })

  // Apply the provider-specific workload. A booting instance then registers via
  // /pods/:podId/instance and the reactive path enters the version lifecycle,
  // exactly as an externally-created deployment would.
  app.decorate('applyWorkload', async (opts, ctx) => {
    // Kubernetes takes rendered manifests; other providers take the neutral spec
    // and render it themselves, because only they hold the platform context
    // (ECS-SUPPORT.md D1). ECS also collapses the Deployment, Service and pull
    // Secret into one resource, so it is a single call (D4).
    if ((app.machinist.provider ?? 'k8s') !== 'k8s') {
      const spec = buildWorkloadSpec({ ...opts, workflowUrl: app.env.PLT_WORKFLOW_URL })
      const created = await app.machinist.applyWorkload(opts.namespace, spec, ctx)
      // The provider's own name for what it created, not the one it was asked
      // for: it normalises to its rules, and every later lookup goes by this.
      // Both names are the same value on ECS, where one service is both.
      const name = created?.name || ecsName(spec.name)
      return { applied: true, controllerName: name, serviceName: name }
    }

    const { deployment, service, pullSecret } = buildWorkload(opts)
    // The pull Secret must exist before the pod pulls its image, so apply it first.
    if (pullSecret) await app.machinist.applySecret(opts.namespace, pullSecret, ctx)
    await app.machinist.applyDeployment(opts.namespace, deployment, ctx)
    await app.machinist.applyService(opts.namespace, service, ctx)
    return {
      applied: true,
      controllerName: deployment.metadata.name,
      serviceName: service.metadata.name
    }
  })

  // Return the desired workload as structured plan steps for an external actor
  // to consume; ICC mutates nothing.
  app.decorate('planWorkload', (opts) => {
    // Providers that take the neutral spec receive that same spec as advice.
    // ICC deliberately does not render provider API calls here: machinist owns
    // the AWS context and reconciliation logic, while advise mode is read-only.
    if ((app.machinist.provider ?? 'k8s') !== 'k8s') {
      const spec = buildWorkloadSpec({ ...opts, workflowUrl: app.env.PLT_WORKFLOW_URL })
      return [planStep('Workload', 'apply', {
        // Redacted for the same reason the Kubernetes Secret is: plans are
        // returned to callers and persisted, and ICC never stores raw registry
        // credentials.
        manifest: spec.pullSecret ? { ...spec, pullSecret: '<redacted>' } : spec,
        description: `create workload ${spec.name} (image ${opts.image})`
      })]
    }

    const { deployment, service, pullSecret } = buildWorkload(opts)
    const name = resourceName(opts.appName, opts.version, opts.image)
    const steps = []
    if (pullSecret) {
      // Redact the credential bytes: plans are returned to callers and persisted
      // (recordAdviseVersion), and ICC never stores raw registry credentials.
      const redacted = { ...pullSecret, data: { '.dockerconfigjson': '<redacted>' } }
      steps.push(planStep('Secret', 'apply', {
        manifest: redacted,
        command: `kubectl apply -n ${opts.namespace} -f - # Secret/${pullSecret.metadata.name}`,
        description: `create image pull secret ${pullSecret.metadata.name}`
      }))
    }
    steps.push(planStep('Deployment', 'apply', {
      manifest: deployment,
      command: `kubectl apply -n ${opts.namespace} -f - # Deployment/${name}`,
      description: `create workload ${name} (image ${opts.image})`
    }))
    steps.push(planStep('Service', 'apply', {
      manifest: service,
      command: `kubectl apply -n ${opts.namespace} -f - # Service/${name}`,
      description: `create service ${name}`
    }))
    return steps
  })
}, {
  name: 'workload',
  dependencies: ['env', 'machinist']
})
