'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fastify = require('fastify')

// Registering a workflow application had four Kubernetes assumptions baked in,
// and the first made the rest unreachable: no service account token, no
// registration at all. ECS never has one, so a workflow app deployed there was
// never registered and never received a handler -- silently, because a missing
// token looks like nothing being wrong.
//
// These drive the real HTTP surface of the workflow service with a stub server,
// so what is asserted is the requests ICC actually sends.

async function workflowService (t) {
  const received = []
  const app = fastify({ logger: false })

  app.post('/api/v1/apps', async (req) => {
    received.push({ path: '/apps', body: req.body, auth: req.headers.authorization })
    return { id: 1 }
  })
  app.post('/api/v1/apps/:appId/k8s-binding', async (req, reply) => {
    received.push({ path: '/k8s-binding', body: req.body, auth: req.headers.authorization })
    reply.code(201)
    return {}
  })
  app.post('/api/v1/apps/:appId/handlers', async (req, reply) => {
    received.push({ path: '/handlers', body: req.body, auth: req.headers.authorization })
    reply.code(201)
    return {}
  })

  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => app.close())
  return { url, received }
}

// The function under test is module-private, so it is reached the way the
// production path reaches it: through the plugin's own export.
function loadRegister ({ token }) {
  const path = require.resolve('../plugins/instances.js')
  delete require.cache[path]
  const k8sPath = require.resolve('../lib/k8s-auth.js')
  const original = require.cache[k8sPath]
  require.cache[k8sPath] = {
    id: k8sPath,
    filename: k8sPath,
    loaded: true,
    exports: {
      getK8sTokenAsync: async () => token,
      k8sAuthHeadersAsync: async () => (token ? { authorization: `Bearer ${token}` } : {})
    }
  }
  const mod = require(path)
  if (original) require.cache[k8sPath] = original
  else delete require.cache[k8sPath]
  // Asserted, not skipped over: a missing export would otherwise turn this
  // whole file into a suite that passes without testing anything.
  assert.ok(mod.registerWorkflowApp, 'plugins/instances.js must export registerWorkflowApp')
  return mod.registerWorkflowApp
}

const base = {
  machineId: 'machine-1',
  deploymentVersion: 'v3',
  servicePort: 3042,
  log: { info () {}, warn () {}, error () {} }
}

test('on ECS it registers without a token, skips the binding, and uses the provider address', async (t) => {
  const registerWorkflowApp = loadRegister({ token: null })
  const { url, received } = await workflowService(t)

  await registerWorkflowApp('leads-demo', 'plt-cluster', {
    ...base,
    workflowUrl: url,
    serviceName: 'leads-demo-v3',
    serviceHostname: 'leads-demo-v3.plt.local'
  })

  assert.deepStrictEqual(received.map(r => r.path), ['/apps', '/handlers'],
    'the k8s binding is meaningless without a service account')
  assert.strictEqual(received[0].auth, undefined, 'nothing to authenticate with')

  const { endpoints } = received[1].body
  assert.strictEqual(received[1].body.machineId, 'plt-cluster/v3',
    'a version Service keeps one stable handler across task replacements')
  assert.strictEqual(received[1].body.serviceScoped, true)
  assert.strictEqual(endpoints.workflow, 'http://leads-demo-v3.plt.local:3042/.well-known/workflow/v1/flow')
})

test('on Kubernetes it still binds the service account and uses cluster DNS', async (t) => {
  const registerWorkflowApp = loadRegister({ token: 'sa-token' })

  const { url, received } = await workflowService(t)

  await registerWorkflowApp('leads-demo', 'platformatic', {
    ...base,
    workflowUrl: url,
    serviceName: 'leads-demo-v3'
  })

  assert.deepStrictEqual(received.map(r => r.path), ['/apps', '/k8s-binding', '/handlers'])
  assert.strictEqual(received[0].auth, 'Bearer sa-token')
  assert.deepStrictEqual(received[1].body, { namespace: 'platformatic', serviceAccount: 'default' })

  const { endpoints } = received[2].body
  assert.strictEqual(received[2].body.machineId, 'platformatic/v3',
    'Kubernetes handlers address the version Service, not a pod')
  assert.strictEqual(received[2].body.serviceScoped, true)
  assert.strictEqual(
    endpoints.step,
    'http://leads-demo-v3.platformatic.svc.cluster.local:3042/.well-known/workflow/v1/step'
  )
})

test('a provider address wins over the Kubernetes convention', async (t) => {
  const registerWorkflowApp = loadRegister({ token: 'sa-token' })

  const { url, received } = await workflowService(t)

  await registerWorkflowApp('leads-demo', 'platformatic', {
    ...base,
    workflowUrl: url,
    serviceName: 'leads-demo-v3',
    serviceHostname: 'leads-demo-v3.plt.local'
  })

  const handlers = received.find(r => r.path === '/handlers')
  assert.match(handlers.body.endpoints.webhook, /^http:\/\/leads-demo-v3\.plt\.local:3042\//)
})
