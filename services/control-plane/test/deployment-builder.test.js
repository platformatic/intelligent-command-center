'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { buildDeployment, buildService, buildPullSecret, resourceName } = require('../lib/deployment-builder')
const { deriveVersion } = require('../lib/version')

test('resourceName uses an explicit version, else a k8s-safe segment from the image tag', () => {
  assert.strictEqual(resourceName('leads-demo', 'v3'), 'leads-demo-v3')
  // no explicit version: name from the image tag (unique per build) so versions coexist
  assert.strictEqual(resourceName('leads-demo', null, 'reg/leads-demo:1783570901756'), 'leads-demo-1783570901756')
  // a derived plt_ id is not a valid k8s name -> falls back to the image tag
  assert.strictEqual(resourceName('leads-demo', 'plt_e0gpABC', 'reg/leads-demo:abc123'), 'leads-demo-abc123')
  // same for an explicit Vercel-shaped dpl_ id (underscore, mixed case)
  assert.strictEqual(resourceName('leads-demo', 'dpl_Qa6XkZtMzvnnPGgzb2VfeebaE8JA', 'reg/leads-demo:abc123'), 'leads-demo-abc123')
})

test('resourceName stays within the 63-character label and Service name limit', () => {
  const app = 'eve-watt-weather-assistant'
  const sha = '77051ea97bc639b54a624e110ff16aa5860d9c75'
  const name = resourceName(app, 'dpl_660MWqumbnNvgHxHCAKGrqe9-oYN', `ghcr.io/platformatic/${app}:${sha}`)
  assert.strictEqual(name.length, 63)
  assert.match(name, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)
  assert.ok(name.startsWith(`${app}-77051ea97bc6`))
  // stable across calls, so later lookups by name find the same workload
  assert.strictEqual(resourceName(app, null, `reg/${app}:${sha}`), name)

  // two builds whose tags only differ past the cut still get different names
  const other = resourceName(app, null, `reg/${app}:${sha.slice(0, 39)}0`)
  assert.notStrictEqual(other, name)
  assert.strictEqual(other.length, 63)

  // names that fit are unchanged
  assert.strictEqual(resourceName('workflow-demo', null, `reg/workflow-demo:${sha}`), `workflow-demo-${sha}`)
})

test('a cut name never ends the prefix on a dash', () => {
  // the 54-character prefix ends right after the '-' in the tag
  const name = resourceName('a'.repeat(50), null, `reg/x:ab-${'c'.repeat(20)}`)
  assert.ok(name.length <= 63)
  assert.ok(name.startsWith(`${'a'.repeat(50)}-ab-`))
  assert.doesNotMatch(name, /--/)
  assert.match(name, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)
})

test('buildDeployment and buildService use the capped name for every reference', () => {
  const opts = {
    appName: 'eve-watt-weather-assistant',
    image: 'reg/eve-watt-weather-assistant:77051ea97bc639b54a624e110ff16aa5860d9c75',
    version: 'dpl_660MWqumbnNvgHxHCAKGrqe9-oYN',
    isWorkflow: true,
    pullSecret: { registry: 'reg', username: 'u', password: 'p' }
  }
  const dep = buildDeployment(opts)
  const svc = buildService(opts)
  const name = dep.metadata.name
  assert.ok(name.length <= 63)
  assert.strictEqual(dep.spec.selector.matchLabels['app.kubernetes.io/instance'], name)
  assert.strictEqual(dep.spec.template.metadata.labels['app.kubernetes.io/instance'], name)
  assert.strictEqual(svc.metadata.name, name)
  assert.strictEqual(svc.spec.selector['app.kubernetes.io/instance'], name)
  assert.strictEqual(dep.spec.template.spec.imagePullSecrets[0].name, buildPullSecret(opts).metadata.name)
})

test('buildDeployment stamps skew labels, ports, probes and env', () => {
  const dep = buildDeployment({
    appName: 'leads-demo',
    image: 'reg/leads-demo:abc',
    version: 'v3',
    hostname: 'leads.example.com',
    minReplicas: 2,
    maxReplicas: 5,
    envVars: { FOO: 'bar' }
  })

  assert.strictEqual(dep.kind, 'Deployment')
  assert.strictEqual(dep.metadata.name, 'leads-demo-v3')
  assert.strictEqual(dep.metadata.labels['app.kubernetes.io/name'], 'leads-demo')
  assert.strictEqual(dep.metadata.labels['app.kubernetes.io/instance'], 'leads-demo-v3')
  assert.strictEqual(dep.metadata.labels['plt.dev/version'], 'v3')
  assert.strictEqual(dep.metadata.labels['icc.platformatic.dev/scaler-min'], '2')
  assert.strictEqual(dep.metadata.labels['icc.platformatic.dev/scaler-max'], '5')
  assert.strictEqual(dep.spec.replicas, 2)
  assert.deepStrictEqual(dep.spec.selector.matchLabels, { 'app.kubernetes.io/instance': 'leads-demo-v3' })

  // Pod labels drive ICC's reactive registration. Only DNS-safe values allowed:
  // the pathPrefix (has a '/') is NOT a label — registration derives it.
  const pod = dep.spec.template.metadata.labels
  assert.strictEqual(pod['platformatic.dev/monitor'], 'prometheus')
  assert.strictEqual(pod['plt.dev/hostname'], 'leads.example.com')
  assert.strictEqual(pod['plt.dev/path'], undefined)

  // Annotation-based Prometheus discovery scrapes the pod on the metrics port.
  const ann = dep.spec.template.metadata.annotations
  assert.strictEqual(ann['prometheus.io/scrape'], 'true')
  assert.strictEqual(ann['prometheus.io/port'], '9090')

  const c = dep.spec.template.spec.containers[0]
  assert.strictEqual(c.image, 'reg/leads-demo:abc')
  assert.deepStrictEqual(c.ports.map(p => p.containerPort), [3042, 9090])
  assert.strictEqual(c.readinessProbe.httpGet.port, 'metrics')
  assert.strictEqual(c.livenessProbe.httpGet.path, '/status')
  const foo = c.env.find(e => e.name === 'FOO')
  assert.strictEqual(foo.value, 'bar')
  const instanceId = c.env.find(e => e.name === 'PLT_INSTANCE_ID')
  assert.strictEqual(instanceId.valueFrom.fieldRef.fieldPath, 'metadata.name')
  const depVersion = c.env.find(e => e.name === 'PLT_DEPLOYMENT_VERSION')
  assert.strictEqual(depVersion.value, 'v3')
})

test('buildDeployment defaults resources, and merges a partial override', () => {
  const base = buildDeployment({ appName: 'leads-demo', image: 'reg/leads-demo:abc', version: 'v3' })
  const r = base.spec.template.spec.containers[0].resources
  assert.strictEqual(r.limits.memory, '1Gi')
  assert.strictEqual(r.requests.memory, '512Mi')

  // Partial override: bump only the memory limit; other fields keep defaults.
  const over = buildDeployment({
    appName: 'leads-demo',
    image: 'reg/leads-demo:abc',
    version: 'v3',
    resources: { limits: { memory: '2Gi' } }
  })
  const ro = over.spec.template.spec.containers[0].resources
  assert.strictEqual(ro.limits.memory, '2Gi')
  assert.strictEqual(ro.limits.cpu, '750m')
  assert.strictEqual(ro.requests.memory, '512Mi')
})

test('buildDeployment omits replicas + scaler labels when unset; adds canonical workflow env', () => {
  const dep = buildDeployment({ appName: 'orders-api', image: 'reg/orders-api:1', version: 'v1', isWorkflow: true })
  assert.strictEqual(dep.spec.replicas, undefined)
  assert.strictEqual(dep.metadata.labels['icc.platformatic.dev/scaler-min'], undefined)
  assert.strictEqual(dep.metadata.labels['plt.dev/workflow'], 'true')
  const env = dep.spec.template.spec.containers[0].env
  const appIdEnv = env.find(e => e.name === 'PLT_WORLD_APP_ID')
  assert.strictEqual(appIdEnv.value, 'orders-api')
  assert.strictEqual(appIdEnv.value, dep.metadata.labels['app.kubernetes.io/name'])
  assert.notStrictEqual(appIdEnv.value, dep.metadata.name)
  const worldVersionEnv = env.find(e => e.name === 'PLT_WORLD_DEPLOYMENT_VERSION')
  assert.strictEqual(worldVersionEnv.value, 'v1')
  const depEnv = env.find(e => e.name === 'PLT_DEPLOYMENT_VERSION')
  assert.strictEqual(depEnv.value, 'v1')
})

test('buildDeployment protects generated env and only emits World env for workflows', () => {
  const reserved = {
    PLT_INSTANCE_ID: 'body-instance',
    PLT_DEPLOYMENT_VERSION: 'body-version',
    PLT_WORLD_APP_ID: 'body-app',
    PLT_WORLD_DEPLOYMENT_VERSION: 'body-world-version'
  }
  const workflow = buildDeployment({
    appName: 'orders-api',
    image: 'reg/orders-api:1',
    version: 'v1',
    isWorkflow: true,
    envVars: { ...reserved, FOO: 'bar' }
  })
  const workflowEnv = workflow.spec.template.spec.containers[0].env

  for (const name of Object.keys(reserved)) {
    assert.strictEqual(workflowEnv.filter(env => env.name === name).length, 1)
  }
  assert.strictEqual(workflowEnv.find(env => env.name === 'PLT_WORLD_APP_ID').value, 'orders-api')
  assert.strictEqual(workflowEnv.find(env => env.name === 'PLT_WORLD_DEPLOYMENT_VERSION').value, 'v1')
  assert.strictEqual(workflowEnv.find(env => env.name === 'PLT_DEPLOYMENT_VERSION').value, 'v1')
  assert.strictEqual(workflowEnv.find(env => env.name === 'FOO').value, 'bar')

  const standard = buildDeployment({
    appName: 'orders-api',
    image: 'reg/orders-api:1',
    version: 'v1',
    envVars: reserved
  })
  const standardEnv = standard.spec.template.spec.containers[0].env
  assert.strictEqual(standardEnv.some(env => env.name === 'PLT_WORLD_APP_ID'), false)
  assert.strictEqual(standardEnv.some(env => env.name === 'PLT_WORLD_DEPLOYMENT_VERSION'), false)
  assert.strictEqual(standardEnv.filter(env => env.name === 'PLT_INSTANCE_ID').length, 1)
  assert.strictEqual(standardEnv.filter(env => env.name === 'PLT_DEPLOYMENT_VERSION').length, 1)
})

test('buildDeployment mints PLT_DEPLOYMENT_VERSION (plt_ id) from the image when version is omitted', () => {
  const dep = buildDeployment({ appName: 'leads-demo', image: 'reg/leads-demo:1.4.2' })
  const depEnv = dep.spec.template.spec.containers[0].env.find(e => e.name === 'PLT_DEPLOYMENT_VERSION')
  assert.strictEqual(depEnv.value, deriveVersion('reg/leads-demo:1.4.2'))
  assert.match(depEnv.value, /^plt_[0-9A-Za-z]{24}$/)
})

test('buildService mirrors the pod selector and exposes both ports; no scaler labels', () => {
  const svc = buildService({ appName: 'leads-demo', version: 'v3' })
  assert.strictEqual(svc.kind, 'Service')
  assert.strictEqual(svc.metadata.name, 'leads-demo-v3')
  assert.strictEqual(svc.spec.type, 'ClusterIP')
  assert.deepStrictEqual(svc.spec.selector, { 'app.kubernetes.io/instance': 'leads-demo-v3' })
  assert.deepStrictEqual(svc.spec.ports.map(p => p.targetPort), ['app', 'metrics'])
  assert.deepStrictEqual(svc.spec.ports.map(p => p.port), [3042, 9090])
  assert.strictEqual(svc.metadata.labels['icc.platformatic.dev/scaler-min'], undefined)
  assert.strictEqual(svc.metadata.labels['platformatic.dev/monitor'], undefined)
})

test('app port defaults to 3042 but is overridable; metrics port stays fixed', () => {
  const dep = buildDeployment({ appName: 'api', image: 'reg/api:1', version: 'v1', port: 8080 })
  assert.deepStrictEqual(dep.spec.template.spec.containers[0].ports.map(p => p.containerPort), [8080, 9090])
  // probes stay on the named metrics port, unaffected by the app port
  assert.strictEqual(dep.spec.template.spec.containers[0].readinessProbe.httpGet.port, 'metrics')

  const svc = buildService({ appName: 'api', version: 'v1', port: 8080 })
  assert.deepStrictEqual(svc.spec.ports.map(p => p.port), [8080, 9090])
  assert.deepStrictEqual(svc.spec.ports.map(p => p.targetPort), ['app', 'metrics'])
})

test('buildDeployment adds imagePullSecrets only when credentials are supplied', () => {
  const bare = buildDeployment({ appName: 'leads-demo', image: 'reg/leads-demo:abc', version: 'v3' })
  assert.strictEqual(bare.spec.template.spec.imagePullSecrets, undefined)

  const withSecret = buildDeployment({
    appName: 'leads-demo',
    image: 'reg/leads-demo:abc',
    version: 'v3',
    pullSecret: { registry: 'reg.example.com', username: 'u', password: 'p' }
  })
  assert.deepStrictEqual(withSecret.spec.template.spec.imagePullSecrets, [{ name: 'leads-demo-v3-pull' }])
})

test('buildPullSecret returns null without creds, else a dockerconfigjson Secret', () => {
  assert.strictEqual(buildPullSecret({ appName: 'leads-demo', image: 'reg/x:1', version: 'v3', pullSecret: null }), null)

  const secret = buildPullSecret({
    appName: 'leads-demo',
    image: 'reg/leads-demo:abc',
    version: 'v3',
    pullSecret: { registry: 'reg.example.com', username: 'alice', password: 's3cret' }
  })
  assert.strictEqual(secret.kind, 'Secret')
  assert.strictEqual(secret.type, 'kubernetes.io/dockerconfigjson')
  assert.strictEqual(secret.metadata.name, 'leads-demo-v3-pull')

  const decoded = JSON.parse(Buffer.from(secret.data['.dockerconfigjson'], 'base64').toString())
  const entry = decoded.auths['reg.example.com']
  assert.strictEqual(entry.username, 'alice')
  assert.strictEqual(entry.password, 's3cret')
  assert.strictEqual(Buffer.from(entry.auth, 'base64').toString(), 'alice:s3cret')
})
