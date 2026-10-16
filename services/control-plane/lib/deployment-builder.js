'use strict'

// Ported from desk/lib/deploy.js (the development/demo templater). ICC reuses
// the pure Deployment/Service object construction and drops desk's side effects
// — the `kubectl apply`, the `docker build`, the run-dir writes, and the
// HTTPRoute (ICC owns routing separately). ICC hands these objects to machinist.

const { createHash } = require('node:crypto')
const { deriveVersion } = require('./version')

// Template defaults for the advise-mode plan: ICC has no running pod to read the
// real values from, so it seeds the manifest it hands the customer to apply. Only
// starting points -- the customer owns the applied workload and can change them.
const DEFAULT_RESOURCES = {
  requests: { memory: '512Mi', cpu: '500m' },
  limits: { memory: '1Gi', cpu: '750m' }
}

// The app's HTTP port defaults to the Watt convention; the deploy request can
// override it (buildDeployment/buildService take a `port`).
const APP_PORT = 3042
const METRICS_PORT = 9090
const RESERVED_ENV_VARS = new Set([
  'PLT_INSTANCE_ID',
  'PLT_DEPLOYMENT_VERSION',
  'PLT_WORLD_APP_ID',
  'PLT_WORLD_DEPLOYMENT_VERSION'
])

// A k8s-safe name segment, unique per version: an explicit --version verbatim when
// it is already a valid RFC1123 label, else the image tag (unique per build). A
// derived plt_ id is NOT a valid resource name ('_' + case-sensitive base62, so it
// cannot be lowercased without risking collisions); it stays the routing/label
// version only, and the workload is named from the image tag -- matching desk so
// versions get their own coexisting Deployment/Service for skew protection.
function resourceVersion (version, image) {
  if (version && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(version)) return version
  const nameAndTag = String(image).slice(String(image).lastIndexOf('/') + 1)
  const colon = nameAndTag.lastIndexOf(':')
  const tag = colon >= 0 ? nameAndTag.slice(colon + 1) : 'latest'
  return tag.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'latest'
}

// The name is also the app.kubernetes.io/instance label value and the Service
// name, both capped at 63 characters by Kubernetes.
const MAX_RESOURCE_NAME_LENGTH = 63
const NAME_HASH_LENGTH = 8

// Resources are named `{appName}-{segment}`; the pod selector matches the same
// value on app.kubernetes.io/instance. A name over the cap (a full git SHA tag
// behind an app name longer than 22 characters is enough) is cut and suffixed
// with a hash of the full name, so versions that only differ past the cut still
// get distinct workloads.
function resourceName (appName, version, image) {
  const name = `${appName}-${resourceVersion(version, image)}`
  if (name.length <= MAX_RESOURCE_NAME_LENGTH) return name
  const hash = createHash('sha256').update(name).digest('hex').slice(0, NAME_HASH_LENGTH)
  const prefix = name.slice(0, MAX_RESOURCE_NAME_LENGTH - NAME_HASH_LENGTH - 1).replace(/[-.]+$/, '')
  return `${prefix}-${hash}`
}

function buildLabels ({ appName, instance, version, isWorkflow, minReplicas, maxReplicas }) {
  const labels = {
    'app.kubernetes.io/name': appName,
    'app.kubernetes.io/instance': instance
  }
  if (version) labels['plt.dev/version'] = version
  if (isWorkflow) labels['plt.dev/workflow'] = 'true'
  if (minReplicas) labels['icc.platformatic.dev/scaler-min'] = String(minReplicas)
  if (maxReplicas) labels['icc.platformatic.dev/scaler-max'] = String(maxReplicas)
  return labels
}

// Per-version pull-secret name; referenced by the Deployment's imagePullSecrets.
function pullSecretName (appName, version, image) {
  return `${resourceName(appName, version, image)}-pull`
}

// A kubernetes.io/dockerconfigjson Secret for pulling a private image. Returns
// null when no credentials were supplied (public image). ICC builds the
// dockerconfigjson from the structured { registry, username, password } so the
// caller never has to assemble it.
function buildPullSecret ({ appName, version, image, pullSecret }) {
  if (!pullSecret) return null
  const { registry, username, password } = pullSecret
  const auth = Buffer.from(`${username}:${password}`).toString('base64')
  const dockerconfig = { auths: { [registry]: { username, password, auth } } }
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: pullSecretName(appName, version, image) },
    type: 'kubernetes.io/dockerconfigjson',
    data: { '.dockerconfigjson': Buffer.from(JSON.stringify(dockerconfig)).toString('base64') }
  }
}

// Merge a partial resources override over the defaults so a caller can set just
// one field (e.g. limits.memory) without dropping the others.
function resolveResources (override) {
  if (!override) return DEFAULT_RESOURCES
  return {
    requests: { ...DEFAULT_RESOURCES.requests, ...(override.requests || {}) },
    limits: { ...DEFAULT_RESOURCES.limits, ...(override.limits || {}) }
  }
}

// The provider-neutral deploy intent, computed once. Kubernetes renders it into
// a Deployment/Service/Secret here; ECS renders it into a task definition and
// service inside machinist, which holds the AWS context ICC does not (execution
// role, subnets, log configuration). See ECS-SUPPORT.md D1.
//
// Provider-specific representations stay out: the spec carries semantic labels,
// ports and health-check intent, but not Kubernetes annotations, probe tuning,
// port objects or imagePullSecrets.
function buildWorkloadSpec ({
  appName, image, version, hostname = null, port = APP_PORT,
  envVars = {}, isWorkflow = false, minReplicas = null, maxReplicas = null,
  pullSecret = null, resources = null, workflowUrl = null
}) {
  // Resolved the same way ICC records versions: explicit version, else the image
  // tag. Exposed to every instance so the app can self-identify its deployment
  // version (skew-aware routing, telemetry). PLT_WORLD_DEPLOYMENT_VERSION stays
  // for Platformatic World, which also reads PLT_DEPLOYMENT_VERSION now.
  const deploymentVersion = version || deriveVersion(image)

  const name = resourceName(appName, version, image)

  return {
    name,
    appName,
    version,
    deploymentVersion,
    image,
    hostname,
    isWorkflow,
    minReplicas,
    maxReplicas,
    pullSecret,
    ports: { app: port, metrics: METRICS_PORT },
    resources: resolveResources(resources),
    // ICC's own identity labels, which are not platform-specific however they
    // are carried: version detection, hostname routing, the workflow expire
    // policy and the scaler bounds all read them. Kubernetes splits them across
    // the Deployment and its pods; a provider with one flat set (ECS tags) gets
    // the union here, which is the pod-level set. Without them an ECS service is
    // untagged and ICC cannot tell what it is looking at.
    labels: {
      ...buildLabels({ appName, instance: name, version, isWorkflow, minReplicas, maxReplicas }),
      ...(hostname ? { 'plt.dev/hostname': hostname } : {})
    },
    // Intent only. Kubernetes tunes its three probes and ECS its single
    // healthCheck plus target-group check from the same two paths.
    healthCheck: { readyPath: '/ready', livePath: '/status', port: 'metrics' },
    // Caller-supplied environment, minus anything ICC injects itself.
    env: Object.entries(envVars)
      .filter(([name]) => !RESERVED_ENV_VARS.has(name))
      .map(([name, value]) => ({ name, value: String(value) })),
    // Injected by ICC and identical on every provider. PLT_INSTANCE_ID is not
    // here: it needs the Kubernetes downward API, and no Platformatic component
    // reads it (watt-extra derives instance identity itself), so ECS omits it.
    platformEnv: [
      { name: 'PLT_DEPLOYMENT_VERSION', value: deploymentVersion },
      ...(isWorkflow
        ? [
            { name: 'PLT_WORLD_APP_ID', value: appName },
            { name: 'PLT_WORLD_DEPLOYMENT_VERSION', value: deploymentVersion },
            // World throws on startup without this, so a workflow app that ICC
            // deployed has to receive it from ICC. Skipped when the caller set
            // it themselves: an explicit value is an override, and injecting a
            // second entry of the same name is resolved differently per
            // provider.
            ...(workflowUrl && !('PLT_WORLD_SERVICE_URL' in envVars)
              ? [{ name: 'PLT_WORLD_SERVICE_URL', value: workflowUrl }]
              : [])
          ]
        : [])
    ]
  }
}

function buildDeployment (opts) {
  const spec = buildWorkloadSpec(opts)
  const { appName, image, version, hostname, isWorkflow, minReplicas, maxReplicas, pullSecret } = spec
  const name = spec.name
  // Recomputed rather than taken from spec.labels: Kubernetes splits these
  // across the Deployment and its pods, and only the pods carry the hostname.
  // spec.labels is the flattened union, for providers that have one set.
  const labels = buildLabels({ appName, instance: name, version, isWorkflow, minReplicas, maxReplicas })

  // Pod labels drive ICC's reactive registration when the pod boots and calls
  // POST /pods/:podId/instance. Only DNS-safe values go here — K8s label values
  // cannot contain '/', so the pathPrefix is NOT a label (registration derives
  // it as `/${appLabel}`); the workflow flag conveys the expire policy.
  const podLabels = { ...labels, 'platformatic.dev/monitor': 'prometheus' }
  if (hostname) podLabels['plt.dev/hostname'] = hostname

  // PLT_INSTANCE_ID sits between the caller's variables and ICC's own, which is
  // where it has always been; only Kubernetes can source it from the pod name.
  const env = [
    ...spec.env,
    { name: 'PLT_INSTANCE_ID', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } },
    ...spec.platformEnv
  ]

  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, labels },
    spec: {
      ...(minReplicas ? { replicas: minReplicas } : {}),
      selector: { matchLabels: { 'app.kubernetes.io/instance': name } },
      template: {
        // Annotations mark the pod for annotation-based Prometheus discovery
        // (kubernetes_sd_configs keep on prometheus.io/scrape); the label above
        // covers PodMonitor-based setups. Both point at the metrics port.
        metadata: {
          labels: podLabels,
          annotations: {
            'prometheus.io/scrape': 'true',
            'prometheus.io/port': String(spec.ports.metrics)
          }
        },
        spec: {
          ...(pullSecret ? { imagePullSecrets: [{ name: pullSecretName(appName, version, image) }] } : {}),
          containers: [
            {
              name,
              image,
              imagePullPolicy: 'Always',
              ports: [
                { name: 'app', containerPort: spec.ports.app, protocol: 'TCP' },
                { name: 'metrics', containerPort: spec.ports.metrics, protocol: 'TCP' }
              ],
              // Probe tuning is Kubernetes-specific; the spec supplies only the
              // paths and the port they answer on.
              readinessProbe: {
                httpGet: { path: spec.healthCheck.readyPath, port: spec.healthCheck.port, scheme: 'HTTP' },
                periodSeconds: 15,
                failureThreshold: 5
              },
              livenessProbe: {
                httpGet: { path: spec.healthCheck.livePath, port: spec.healthCheck.port, scheme: 'HTTP' },
                periodSeconds: 2,
                successThreshold: 1,
                timeoutSeconds: 1,
                failureThreshold: 5
              },
              startupProbe: {
                httpGet: { path: spec.healthCheck.readyPath, port: spec.healthCheck.port, scheme: 'HTTP' },
                initialDelaySeconds: 5,
                periodSeconds: 3,
                successThreshold: 1,
                failureThreshold: 15
              },
              env,
              resources: spec.resources
            }
          ]
        }
      }
    }
  }
}

function buildService ({ appName, version, image, port = APP_PORT, isWorkflow = false, headless = false }) {
  const name = resourceName(appName, version, image)
  const labels = buildLabels({ appName, instance: name, version, isWorkflow })

  return {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, labels },
    spec: {
      type: 'ClusterIP',
      ...(headless ? { clusterIP: 'None' } : {}),
      selector: { 'app.kubernetes.io/instance': name },
      ports: [
        { name: 'app', protocol: 'TCP', port, targetPort: 'app' },
        { name: 'metrics', protocol: 'TCP', port: METRICS_PORT, targetPort: 'metrics' }
      ]
    }
  }
}

module.exports = { buildWorkloadSpec, buildDeployment, buildService, buildPullSecret, pullSecretName, resourceName, resourceVersion, DEFAULT_RESOURCES, APP_PORT }
