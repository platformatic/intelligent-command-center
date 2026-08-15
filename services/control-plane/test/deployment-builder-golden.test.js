'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { buildDeployment, buildService, buildWorkloadSpec } = require('../lib/deployment-builder')

// The Kubernetes manifests are now rendered from the provider-neutral workload
// spec (see ECS-SUPPORT.md D1). The field-level tests in
// deployment-builder.test.js do not catch reordering or a dropped key, so this
// pins the whole rendered output. Regenerate the fixture only when the
// Kubernetes output is meant to change.
const GOLDEN = JSON.parse(readFileSync(join(__dirname, 'fixtures/k8s-workload-golden.json'), 'utf8'))

const OPTS = {
  appName: 'my-app',
  image: 'registry.example.com/my-app:2.3.4',
  version: 'v3',
  hostname: 'my-app.example.com',
  port: 9999,
  envVars: { A: '1', B: 2 },
  isWorkflow: true,
  minReplicas: 3,
  maxReplicas: 10,
  pullSecret: { registry: 'registry.example.com', username: 'u', password: 'p' },
  resources: { limits: { cpu: '2' } }
}

test('buildDeployment output is unchanged by the workload-spec extraction', () => {
  assert.deepStrictEqual(buildDeployment(OPTS), GOLDEN.deployment)
})

test('buildService output is unchanged by the workload-spec extraction', () => {
  assert.deepStrictEqual(buildService(OPTS), GOLDEN.service)
})

test('buildWorkloadSpec carries intent without any Kubernetes shapes', () => {
  const spec = buildWorkloadSpec(OPTS)

  assert.strictEqual(spec.name, 'my-app-v3')
  assert.strictEqual(spec.deploymentVersion, 'v3')
  assert.deepStrictEqual(spec.ports, { app: 9999, metrics: 9090 })
  assert.deepStrictEqual(spec.healthCheck, { readyPath: '/ready', livePath: '/status', port: 'metrics' })
  assert.deepStrictEqual(spec.resources, {
    requests: { memory: '512Mi', cpu: '500m' },
    limits: { memory: '1Gi', cpu: '2' }
  })

  // No Kubernetes shapes leak into the spec. Label KEYS are not in this list:
  // `app.kubernetes.io/name` and friends are ICC's identity labels on every
  // provider -- machinist maps ECS tags to labels verbatim, and ICC queries by
  // those exact keys regardless of provider. The prefix is a naming convention,
  // not a Kubernetes dependency.
  const serialised = JSON.stringify(spec)
  for (const k8sism of ['apiVersion', 'kind', 'fieldRef', 'Probe', 'imagePullSecrets']) {
    assert.ok(!serialised.includes(k8sism), `spec must not carry ${k8sism}`)
  }

  // The spec must carry them, in fact: they become ECS tags verbatim, and an
  // untagged service is one ICC cannot recognise as a version, as an app, or as
  // a workflow at all.
  assert.deepStrictEqual(spec.labels, {
    'app.kubernetes.io/name': 'my-app',
    'app.kubernetes.io/instance': 'my-app-v3',
    'plt.dev/version': 'v3',
    'plt.dev/workflow': 'true',
    'icc.platformatic.dev/scaler-min': '3',
    'icc.platformatic.dev/scaler-max': '10',
    'plt.dev/hostname': 'my-app.example.com'
  })
})

test('buildWorkloadSpec splits caller env from ICC-injected env', () => {
  const spec = buildWorkloadSpec({
    appName: 'app',
    image: 'reg/app:1',
    isWorkflow: true,
    envVars: { FOO: 'bar', PLT_INSTANCE_ID: 'ignored', PLT_DEPLOYMENT_VERSION: 'ignored' }
  })

  assert.deepStrictEqual(spec.env, [{ name: 'FOO', value: 'bar' }])
  assert.deepStrictEqual(spec.platformEnv.map(e => e.name), [
    'PLT_DEPLOYMENT_VERSION', 'PLT_WORLD_APP_ID', 'PLT_WORLD_DEPLOYMENT_VERSION'
  ])
  // PLT_INSTANCE_ID needs the downward API and has no reader, so it is a
  // Kubernetes rendering detail rather than part of the intent.
  assert.ok(!JSON.stringify(spec).includes('PLT_INSTANCE_ID'))
})

test('non-workflow apps get no World env', () => {
  const spec = buildWorkloadSpec({ appName: 'app', image: 'reg/app:1' })
  assert.deepStrictEqual(spec.platformEnv.map(e => e.name), ['PLT_DEPLOYMENT_VERSION'])
})
