'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const workloadPlugin = require('../plugins/workload')

function buildApp (calls, provider, env = {}) {
  const app = fastify({ logger: false })
  app.register(fp(async (app) => { app.decorate('env', env) }, { name: 'env' }))
  app.register(fp(async (app) => {
    app.decorate('machinist', {
      provider,
      applySecret: async (ns, secret) => { calls.applySecret.push({ ns, secret }) },
      applyDeployment: async (ns, dep) => { calls.applyDeployment.push({ ns, dep }) },
      applyService: async (ns, svc) => { calls.applyService.push({ ns, svc }) },
      applyWorkload: async (ns, spec) => { calls.applyWorkload.push({ ns, spec }) }
    })
  }, { name: 'machinist' }))
  app.register(workloadPlugin)
  return app
}

function newCalls () {
  return { applySecret: [], applyDeployment: [], applyService: [], applyWorkload: [] }
}

const ctx = { logger: { info () {}, error () {} } }
const baseOpts = { appName: 'leads-demo', image: 'reg.example.com/leads-demo:abc', version: 'v3', namespace: 'platformatic', port: 3042 }
const creds = { registry: 'reg.example.com', username: 'u', password: 'sekret' }

test('applyWorkload applies the pull Secret, then the Deployment and Service', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls)
  await app.ready()
  t.after(() => app.close())

  const res = await app.applyWorkload({ ...baseOpts, pullSecret: creds }, ctx)
  assert.strictEqual(res.applied, true)
  assert.strictEqual(res.controllerName, 'leads-demo-v3')
  assert.strictEqual(calls.applySecret.length, 1)
  assert.strictEqual(calls.applySecret[0].secret.type, 'kubernetes.io/dockerconfigjson')
  assert.deepStrictEqual(calls.applyDeployment[0].dep.spec.template.spec.imagePullSecrets, [{ name: 'leads-demo-v3-pull' }])
  assert.strictEqual(calls.applyService.length, 1)
})

test('applyWorkload skips the Secret when no credentials are supplied', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls)
  await app.ready()
  t.after(() => app.close())

  await app.applyWorkload({ ...baseOpts }, ctx)
  assert.strictEqual(calls.applySecret.length, 0)
  assert.strictEqual(calls.applyDeployment.length, 1)
  assert.strictEqual(calls.applyDeployment[0].dep.spec.template.spec.imagePullSecrets, undefined)
})

test('planWorkload includes a redacted Secret step and never leaks credentials', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls)
  await app.ready()
  t.after(() => app.close())

  const plan = app.planWorkload({ ...baseOpts, pullSecret: creds })
  const secretStep = plan.find(s => s.kind === 'Secret')
  assert.ok(secretStep, 'plan has a Secret step')
  assert.strictEqual(secretStep.manifest.data['.dockerconfigjson'], '<redacted>')
  assert.ok(!JSON.stringify(plan).includes('sekret'), 'plan does not contain the password')
  const depStep = plan.find(s => s.kind === 'Deployment')
  assert.deepStrictEqual(depStep.manifest.spec.template.spec.imagePullSecrets, [{ name: 'leads-demo-v3-pull' }])
})

test('planWorkload has no Secret step when no credentials are supplied', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls)
  await app.ready()
  t.after(() => app.close())

  const plan = app.planWorkload({ ...baseOpts })
  assert.strictEqual(plan.find(s => s.kind === 'Secret'), undefined)
  assert.ok(plan.find(s => s.kind === 'Deployment'))
})

test('an explicit k8s provider still applies rendered manifests', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls, 'k8s')
  await app.ready()
  t.after(() => app.close())

  await app.applyWorkload({ ...baseOpts }, ctx)
  assert.strictEqual(calls.applyDeployment.length, 1)
  assert.strictEqual(calls.applyWorkload.length, 0)
})

test('a workflow app on kubernetes gets the World service URL', async (t) => {
  const calls = newCalls()
  const workflowUrl = 'http://workflow.platformatic.svc.cluster.local:3042'
  const app = buildApp(calls, 'k8s', { PLT_WORKFLOW_URL: workflowUrl })
  await app.ready()
  t.after(() => app.close())

  await app.applyWorkload({ ...baseOpts, isWorkflow: true }, ctx)
  const env = calls.applyDeployment[0].dep.spec.template.spec.containers[0].env
  assert.deepStrictEqual(env.find(e => e.name === 'PLT_WORLD_SERVICE_URL'), { name: 'PLT_WORLD_SERVICE_URL', value: workflowUrl })

  const [step] = app.planWorkload({ ...baseOpts, isWorkflow: true }).filter(s => s.manifest?.kind === 'Deployment')
  const planned = step.manifest.spec.template.spec.containers[0].env
  assert.ok(planned.some(e => e.name === 'PLT_WORLD_SERVICE_URL' && e.value === workflowUrl))
})

test('an explicit PLT_WORLD_SERVICE_URL wins on kubernetes', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls, 'k8s', { PLT_WORKFLOW_URL: 'http://workflow:3042' })
  await app.ready()
  t.after(() => app.close())

  await app.applyWorkload({ ...baseOpts, isWorkflow: true, envVars: { PLT_WORLD_SERVICE_URL: 'http://custom:1234' } }, ctx)
  const world = calls.applyDeployment[0].dep.spec.template.spec.containers[0].env.filter(e => e.name === 'PLT_WORLD_SERVICE_URL')
  assert.deepStrictEqual(world, [{ name: 'PLT_WORLD_SERVICE_URL', value: 'http://custom:1234' }])
})

test('a non-workflow app on kubernetes gets no World service URL', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls, 'k8s', { PLT_WORKFLOW_URL: 'http://workflow:3042' })
  await app.ready()
  t.after(() => app.close())

  await app.applyWorkload({ ...baseOpts }, ctx)
  const env = calls.applyDeployment[0].dep.spec.template.spec.containers[0].env
  assert.ok(!env.some(e => e.name === 'PLT_WORLD_SERVICE_URL'))
})

test('a non-k8s provider gets the neutral spec on a single call', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls, 'ecs')
  await app.ready()
  t.after(() => app.close())

  const res = await app.applyWorkload({ ...baseOpts, pullSecret: creds }, ctx)

  // ECS collapses the Deployment, Service and pull Secret into one resource.
  assert.strictEqual(calls.applyDeployment.length, 0)
  assert.strictEqual(calls.applyService.length, 0)
  assert.strictEqual(calls.applySecret.length, 0)
  assert.strictEqual(calls.applyWorkload.length, 1)

  const { ns, spec } = calls.applyWorkload[0]
  assert.strictEqual(ns, 'platformatic')
  assert.strictEqual(spec.name, 'leads-demo-v3')
  assert.strictEqual(spec.image, 'reg.example.com/leads-demo:abc')
  assert.deepStrictEqual(spec.pullSecret, creds)
  assert.deepStrictEqual(res, { applied: true, controllerName: 'leads-demo-v3', serviceName: 'leads-demo-v3' })

  // No Kubernetes shapes reach a non-k8s provider.
  const serialised = JSON.stringify(spec)
  for (const k8sism of ['apiVersion', 'kind', 'fieldRef', 'imagePullSecrets']) {
    assert.ok(!serialised.includes(k8sism), `spec must not carry ${k8sism}`)
  }
})

// ECS advice carries the same neutral workload spec manage mode sends to
// machinist. ICC must not duplicate machinist's AWS reconciler as shell.

test('planWorkload emits structured manifest-only advice outside kubernetes', async (t) => {
  const app = buildApp(newCalls(), 'ecs')
  await app.ready()
  t.after(() => app.close())

  const steps = app.planWorkload({ ...baseOpts, hostname: 'leads.example.com' })

  assert.strictEqual(steps.length, 1, 'ECS collapses the Deployment, Service and Secret into one workload')
  assert.strictEqual(steps[0].kind, 'Workload')
  assert.strictEqual(steps[0].command, null)
  // The manifest is the neutral spec, the same one manage mode sends.
  assert.strictEqual(steps[0].manifest.name, 'leads-demo-v3')
  assert.strictEqual(steps[0].manifest.image, baseOpts.image)
  assert.strictEqual(steps[0].manifest.hostname, 'leads.example.com')
})

test('planWorkload still emits kubectl on kubernetes', async (t) => {
  const app = buildApp(newCalls())
  await app.ready()
  t.after(() => app.close())

  const steps = app.planWorkload(baseOpts)

  assert.deepStrictEqual(steps.map(s => s.kind), ['Deployment', 'Service'])
  for (const step of steps) assert.match(step.command, /^kubectl apply/)
})

test('an ecs plan never carries the registry credentials', async (t) => {
  const app = buildApp(newCalls(), 'ecs')
  await app.ready()
  t.after(() => app.close())

  const [step] = app.planWorkload({ ...baseOpts, pullSecret: creds })

  assert.strictEqual(step.manifest.pullSecret, '<redacted>')
  assert.ok(!JSON.stringify(step).includes('sekret'), 'plans are returned to callers and persisted')
})

test('the workload name is the one the provider will use', async (t) => {
  const app = buildApp(newCalls(), 'ecs')
  await app.ready()
  t.after(() => app.close())

  // Anything that later refers to the workload by name -- a route plan backend,
  // a prospective version -- has to use this, or it names a service that does
  // not exist on ECS.
  assert.strictEqual(
    app.workloadName({ ...baseOpts, version: 'v1.2.3' }),
    'leads-demo-v1-2-3-9d2ee3'
  )
  assert.strictEqual(app.workloadName(baseOpts), 'leads-demo-v3', 'a valid name is untouched')
})

test('kubernetes keeps the name it always had', async (t) => {
  const app = buildApp(newCalls())
  await app.ready()
  t.after(() => app.close())

  assert.strictEqual(app.workloadName({ ...baseOpts, version: 'v1.2.3' }), 'leads-demo-v1.2.3')
})

test('manage mode reports the name the provider actually created', async (t) => {
  const calls = newCalls()
  const app = buildApp(calls, 'ecs')
  await app.ready()
  t.after(() => app.close())

  // The provider normalises to its own rules, so its answer is authoritative;
  // returning the requested name would name a service that is not there.
  app.machinist.applyWorkload = async (ns, spec) => {
    calls.applyWorkload.push({ ns, spec })
    return { name: 'leads-demo-v1-2-3-9d2ee3', created: true }
  }

  const res = await app.applyWorkload({ ...baseOpts, version: 'v1.2.3' }, ctx)

  assert.strictEqual(res.controllerName, 'leads-demo-v1-2-3-9d2ee3')
  assert.strictEqual(res.serviceName, 'leads-demo-v1-2-3-9d2ee3')
})
