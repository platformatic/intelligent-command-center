'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const deployRoute = require('../routes/deploy')
const { buildDeployment, resourceName } = require('../lib/deployment-builder')
const { deriveVersion } = require('../lib/version')
const authPlugin = require('../plugins/auth')

function buildApp (opts = {}) {
  const app = fastify({ logger: false })
  const calls = { applyWorkload: [], planWorkload: [], getDesiredRouting: [], planHTTPRoute: [], recordAdviseVersion: [] }

  app.register(fp(async (app) => {
    // Mirror the env plugin: routes read the cluster apps domain off app.env to
    // derive an application's public hostname on deploy.
    app.decorate('env', opts.env ?? {})
    app.decorate('getApplicationById', async (id) => opts.applications?.[id] ?? null)
    // The deploy API no longer gates on the mode, but /deploy/plan still reports it.
    app.decorate('resolveActuationMode', async () => ({ mode: opts.mode ?? 'observe' }))
    app.decorate('recordAdviseVersion', async (o) => { calls.recordAdviseVersion.push(o) })
    app.decorate('getLatestDeployment', async () => opts.latestDeployment ?? null)
    app.decorate('applyWorkload', async (o) => {
      calls.applyWorkload.push(o)
      const name = `${o.appName}-${o.version}`
      return { applied: true, controllerName: name, serviceName: name }
    })
    // Decorated by the workload plugin in production. The deploy plan names
    // the prospective route backend with it, because on a provider that
    // normalises names the Kubernetes-shaped one refers to nothing.
    app.decorate('workloadName', (o) => (opts.workloadName ? opts.workloadName(o) : `${o.appName}-${o.version}`))
    app.decorate('planWorkload', (o) => {
      calls.planWorkload.push(o)
      return [{ kind: 'Deployment', action: 'apply', manifest: buildDeployment(o), command: 'kubectl apply' }]
    })
    // Routing helpers are skew-only: when skew protection is off they are not
    // decorated, and the deploy plan must degrade to workload-only.
    if (!opts.skewOff) {
      app.decorate('getDesiredRouting', async (appLabel, versionLabel, prospective = null) => {
        calls.getDesiredRouting.push({ appLabel, versionLabel, prospective })
        return { productionVersion: prospective, drainingVersions: [], stagedVersions: [] }
      })
      app.decorate('planHTTPRoute', async (o) => {
        calls.planHTTPRoute.push(o)
        return { kind: 'HTTPRoute', action: 'apply', manifest: { metadata: { name: o.appName } }, command: 'kubectl apply' }
      })
    }
  }, { name: 'mocks' }))

  app.register(authPlugin)
  app.register(deployRoute)
  return { app, calls }
}

const APP_ID = 'app-1'
const apps = { [APP_ID]: { id: APP_ID, name: 'leads-demo' } }

function deploy (app, body) {
  return app.inject({ method: 'POST', url: `/applications/${APP_ID}/deploy`, payload: body })
}

// ── deploy: always creates the workload; ICC observes the pod afterwards ──

test('deploy creates the workload (Deployment + Service)', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3' })
  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.strictEqual(body.deployed, true)
  assert.strictEqual(body.controllerName, 'leads-demo-v3')
  assert.strictEqual(calls.applyWorkload.length, 1)
  assert.strictEqual(calls.planWorkload.length, 0)
})

test('deploy accepts a Vercel-shaped dpl_ version and names the workload from the image tag', async (t) => {
  const { app, calls } = buildApp({
    applications: apps,
    latestDeployment: { namespace: 'platformatic' },
    workloadName: (o) => resourceName(o.appName, o.version, o.image)
  })
  await app.ready()
  t.after(() => app.close())

  const version = 'dpl_Qa6XkZtMzvnnPGgzb2VfeebaE8JA'
  const res = await deploy(app, { image: 'reg/leads-demo:20261015150527', version })
  assert.strictEqual(res.statusCode, 200, res.body)
  // the label/routing key is the id verbatim ...
  assert.strictEqual(calls.applyWorkload[0].version, version)
  // ... while the k8s object name falls back to the image tag, as for plt_ ids
  const deployment = buildDeployment(calls.applyWorkload[0])
  assert.strictEqual(deployment.metadata.name, 'leads-demo-20261015150527')
  assert.strictEqual(deployment.metadata.labels['plt.dev/version'], version)
})

test('deploy rejects versions that are not valid label values', async (t) => {
  const { app } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  for (const version of ['v3/beta', '_v3', 'v3-', 'v3+1', 'a'.repeat(64)]) {
    const res = await deploy(app, { image: 'reg/leads-demo:abc', version })
    assert.strictEqual(res.statusCode, 400, `${version} should be rejected`)
  }
})

test('workflow deploy uses the canonical application identity', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, {
    image: 'reg/leads-demo:abc',
    version: 'v3',
    expirePolicy: 'workflow'
  })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(calls.applyWorkload[0].appName, 'leads-demo')
  assert.strictEqual(calls.applyWorkload[0].isWorkflow, true)
})

test('workflow deploy plan protects generated World metadata', async (t) => {
  const { app } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({
    method: 'POST',
    url: `/applications/${APP_ID}/deploy/plan`,
    payload: {
      image: 'reg/leads-demo:abc',
      version: 'v3',
      expirePolicy: 'workflow',
      env: {
        PLT_INSTANCE_ID: 'body-instance',
        PLT_DEPLOYMENT_VERSION: 'body-version',
        PLT_WORLD_APP_ID: APP_ID,
        PLT_WORLD_DEPLOYMENT_VERSION: 'body-world-version'
      }
    }
  })
  assert.strictEqual(res.statusCode, 200)
  const manifest = JSON.parse(res.body).plan.find(step => step.kind === 'Deployment').manifest
  const env = manifest.spec.template.spec.containers[0].env
  assert.strictEqual(manifest.metadata.labels['app.kubernetes.io/name'], 'leads-demo')
  assert.strictEqual(env.find(item => item.name === 'PLT_WORLD_APP_ID').value, 'leads-demo')
  assert.strictEqual(env.find(item => item.name === 'PLT_WORLD_DEPLOYMENT_VERSION').value, 'v3')
  for (const name of ['PLT_INSTANCE_ID', 'PLT_DEPLOYMENT_VERSION', 'PLT_WORLD_APP_ID', 'PLT_WORLD_DEPLOYMENT_VERSION']) {
    assert.strictEqual(env.filter(item => item.name === name).length, 1)
  }
})

test('deploy rejects unknown expiry policies', async (t) => {
  const { app } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, { image: 'reg/leads-demo:abc', expirePolicy: 'unknown' })
  assert.strictEqual(res.statusCode, 400)
})

// ── hostname/pathPrefix derivation: CI calls /deploy with neither, ICC derives
//    the public hostname from the app name and always serves at '/' ──

test('derives {app-name}.<PLT_APPS_DOMAIN> hostname and a "/" path prefix', async (t) => {
  const { app, calls } = buildApp({
    applications: apps,
    latestDeployment: { namespace: 'platformatic' },
    env: { PLT_APPS_DOMAIN: 'apps.platformatic.run' }
  })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3' })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(calls.applyWorkload.length, 1)
  assert.strictEqual(calls.applyWorkload[0].hostname, 'leads-demo.apps.platformatic.run')
  assert.strictEqual(calls.applyWorkload[0].pathPrefix, '/')
})

test('deploy/plan routes the derived hostname at "/" in the HTTPRoute step', async (t) => {
  const { app, calls } = buildApp({
    applications: apps,
    mode: 'advise',
    latestDeployment: { namespace: 'platformatic' },
    env: { PLT_APPS_DOMAIN: 'apps.platformatic.run' }
  })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({
    method: 'POST',
    url: `/applications/${APP_ID}/deploy/plan`,
    payload: { image: 'reg/leads-demo:abc', version: 'v3' }
  })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(calls.planHTTPRoute.length, 1)
  assert.strictEqual(calls.planHTTPRoute[0].hostname, 'leads-demo.apps.platformatic.run')
  assert.strictEqual(calls.planHTTPRoute[0].pathPrefix, '/')
})

test('an explicit body.hostname overrides the derived one', async (t) => {
  const { app, calls } = buildApp({
    applications: apps,
    latestDeployment: { namespace: 'platformatic' },
    env: { PLT_APPS_DOMAIN: 'apps.platformatic.run' }
  })
  await app.ready()
  t.after(() => app.close())

  await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3', hostname: 'custom.example.com' })
  assert.strictEqual(calls.applyWorkload[0].hostname, 'custom.example.com')
})

test('no PLT_APPS_DOMAIN: no hostname, but still serves at "/"', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3' })
  assert.strictEqual(calls.applyWorkload[0].hostname, null)
  assert.strictEqual(calls.applyWorkload[0].pathPrefix, '/')
})

test('deploy applies regardless of actuation mode (observe and advise both deploy)', async (t) => {
  for (const mode of ['observe', 'advise']) {
    const { app, calls } = buildApp({ applications: apps, mode, latestDeployment: { namespace: 'platformatic' } })
    await app.ready()
    t.after(() => app.close())

    const res = await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3' })
    assert.strictEqual(res.statusCode, 200, `mode ${mode}`)
    assert.strictEqual(JSON.parse(res.body).deployed, true, `mode ${mode}`)
    assert.strictEqual(calls.applyWorkload.length, 1, `mode ${mode}`)
    assert.strictEqual(calls.recordAdviseVersion.length, 0, `mode ${mode}`)
  }
})

test('deploy forwards pullSecret credentials to the workload', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const pullSecret = { registry: 'reg.example.com', username: 'u', password: 'p' }
  const res = await deploy(app, { image: 'reg.example.com/leads-demo:abc', version: 'v3', pullSecret })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(calls.applyWorkload.length, 1)
  assert.deepStrictEqual(calls.applyWorkload[0].pullSecret, pullSecret)
})

test('explicit namespace overrides the latest deployment', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3', namespace: 'custom-ns' })
  assert.strictEqual(calls.applyWorkload[0].namespace, 'custom-ns')
})

test('version omitted: mints a plt_ id derived from the image', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, { image: 'reg/leads-demo:abc123' })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(calls.applyWorkload[0].version, deriveVersion('reg/leads-demo:abc123'))
  assert.match(calls.applyWorkload[0].version, /^plt_[0-9A-Za-z]{24}$/)
})

test('version omitted, untagged image: still mints a plt_ id', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  await deploy(app, { image: 'localhost:5000/leads-demo' })
  assert.strictEqual(calls.applyWorkload[0].version, deriveVersion('localhost:5000/leads-demo'))
})

test('returns 404 for an unknown application', async (t) => {
  const { app } = buildApp({ applications: {} })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({ method: 'POST', url: '/applications/nope/deploy', payload: { image: 'x', version: 'v1' } })
  assert.strictEqual(res.statusCode, 404)
})

// ── token-scoped deploy: the app comes from the deploy token, not the URL ──

test('token-scoped POST /deploy resolves the app from the token and applies', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({
    method: 'POST',
    url: '/deploy',
    headers: { 'x-user': JSON.stringify({ type: 'deploy-token', applicationId: APP_ID }) },
    payload: { image: 'reg/leads-demo:abc', version: 'v3' }
  })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.body).deployed, true)
  assert.strictEqual(calls.applyWorkload.length, 1)
})

test('token-scoped POST /deploy without a token principal is a 400', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({ method: 'POST', url: '/deploy', payload: { image: 'x', version: 'v1' } })
  assert.strictEqual(res.statusCode, 400)
  assert.strictEqual(calls.applyWorkload.length, 0)
})

// ── /deploy/plan: read-only dry-run, mutates nothing, reports the mode ──

test('deploy/plan returns the plan read-only and never applies', async (t) => {
  const { app, calls } = buildApp({ applications: apps, mode: 'observe', latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({ method: 'POST', url: `/applications/${APP_ID}/deploy/plan`, payload: { image: 'reg/leads-demo:abc', version: 'v3' } })
  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.strictEqual(body.intent, 'deploy')
  assert.strictEqual(body.mode, 'observe')
  assert.strictEqual(body.plan[0].kind, 'Deployment')
  assert.ok(body.plan.find(s => s.kind === 'HTTPRoute'), 'plan includes the HTTPRoute step')
  assert.strictEqual(calls.applyWorkload.length, 0)
  assert.strictEqual(calls.planWorkload.length, 1)
})

test('token-scoped POST /deploy/plan resolves the app from the token, read-only', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({
    method: 'POST',
    url: '/deploy/plan',
    headers: { 'x-user': JSON.stringify({ type: 'deploy-token', applicationId: APP_ID }) },
    payload: { image: 'reg/leads-demo:abc', version: 'v3' }
  })
  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.strictEqual(body.intent, 'deploy')
  assert.ok(body.plan.find(s => s.kind === 'HTTPRoute'))
  assert.strictEqual(calls.applyWorkload.length, 0)
})

// ── skew off: no routing decorators; deploy still applies, plan degrades ──

test('skew off: deploy applies the workload', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' }, skewOff: true })
  await app.ready()
  t.after(() => app.close())

  const res = await deploy(app, { image: 'reg/leads-demo:abc', version: 'v3' })
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.body).deployed, true)
  assert.strictEqual(calls.applyWorkload.length, 1)
})

test('skew off: deploy/plan plans the workload only, no routing', async (t) => {
  const { app, calls } = buildApp({ applications: apps, latestDeployment: { namespace: 'platformatic' }, skewOff: true })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({ method: 'POST', url: `/applications/${APP_ID}/deploy/plan`, payload: { image: 'reg/leads-demo:abc', version: 'v3' } })
  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.body)
  assert.strictEqual(body.plan.find(s => s.kind === 'HTTPRoute'), undefined)
  assert.strictEqual(calls.planWorkload.length, 1)
})

// ── the prospective route backend has to name what the provider will create ──
//
// The deploy plan is built before anything is deployed, so it cannot ask the
// provider what the workload ended up being called; it has to derive the same
// name. On ECS that is not the Kubernetes-shaped one: dots are rejected there,
// so `leads-demo-v1.2.3` becomes `leads-demo-v1-2-3-<digest>`. Getting this
// wrong produces a plan whose route backend resolves to no service at all.

test('the deploy plan routes to the name the provider will create', async (t) => {
  const { app, calls } = buildApp({
    applications: apps,
    // What the workload plugin returns on a provider that normalises names.
    workloadName: (o) => `${o.appName}-v1-2-3-9d2ee3`
  })
  await app.ready()
  t.after(() => app.close())

  const res = await app.inject({
    method: 'POST',
    url: `/applications/${APP_ID}/deploy/plan`,
    payload: { image: 'reg.example.com/leads-demo:abc', version: 'v1.2.3', hostname: 'leads.example.com' }
  })

  assert.strictEqual(res.statusCode, 200)
  const [{ prospective }] = calls.getDesiredRouting
  assert.strictEqual(prospective.serviceName, 'leads-demo-v1-2-3-9d2ee3')
  assert.ok(!JSON.stringify(calls.planHTTPRoute).includes('leads-demo-v1.2.3'),
    'no dotted service name may reach the route plan')
})

test('the deploy plan still uses the plain name on kubernetes', async (t) => {
  const { app, calls } = buildApp({ applications: apps })
  await app.ready()
  t.after(() => app.close())

  await app.inject({
    method: 'POST',
    url: `/applications/${APP_ID}/deploy/plan`,
    payload: { image: 'reg.example.com/leads-demo:abc', version: 'v3', hostname: 'leads.example.com' }
  })

  assert.strictEqual(calls.getDesiredRouting[0].prospective.serviceName, 'leads-demo-v3')
})

// ── permissions: personas forged through x-user ──

const viewer = { id: 'u1', role: 'user', grants: { all: null, apps: { [APP_ID]: 'viewer' } } }
const admin = { id: 'u2', role: 'user', grants: { all: null, apps: { [APP_ID]: 'admin' } } }
const none = { id: 'u3', role: 'user', grants: { all: null, apps: {} } }

test('deploy: only an app admin (or its deploy token) can deploy or plan', async (t) => {
  const { app, calls } = buildApp({ applications: { ...apps, other: { id: 'other', name: 'other' } }, latestDeployment: { namespace: 'platformatic' } })
  await app.ready()
  t.after(() => app.close())

  const payload = { image: 'reg/leads-demo:abc', version: 'v3' }
  for (const user of [viewer, none]) {
    for (const url of [`/applications/${APP_ID}/deploy`, `/applications/${APP_ID}/deploy/plan`]) {
      const res = await app.inject({ method: 'POST', url, headers: { 'x-user': JSON.stringify(user) }, payload })
      assert.strictEqual(res.statusCode, 403, url)
    }
  }
  assert.strictEqual(calls.applyWorkload.length, 0)

  const ok = await app.inject({ method: 'POST', url: `/applications/${APP_ID}/deploy`, headers: { 'x-user': JSON.stringify(admin) }, payload })
  assert.strictEqual(ok.statusCode, 200)
  assert.strictEqual(calls.applyWorkload.length, 1)

  const token = { 'x-user': JSON.stringify({ type: 'deploy-token', applicationId: APP_ID }) }
  const otherApp = await app.inject({ method: 'POST', url: '/applications/other/deploy', headers: token, payload })
  assert.strictEqual(otherApp.statusCode, 403)

  // The token-scoped route takes the application from a deploy token only.
  const userScoped = await app.inject({ method: 'POST', url: '/deploy', headers: { 'x-user': JSON.stringify({ ...admin, applicationId: APP_ID }) }, payload })
  assert.strictEqual(userScoped.statusCode, 400)
  assert.strictEqual(calls.applyWorkload.length, 1)
})
