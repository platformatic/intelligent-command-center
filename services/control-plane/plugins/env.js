'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

const schema = {
  type: 'object',
  required: [
    'PLT_CONTROL_PLANE_DEFAULT_THREADS',
    'PLT_CONTROL_PLANE_DEFAULT_HEAP',
    'PLT_MACHINIST_URL',
    'PLT_EXTERNAL_CRON_URL',
    'PLT_EXTERNAL_COMPLIANCE_URL',
    'PLT_EXTERNAL_TRAFFIC_INSPECTOR_URL',
    'PLT_EXTERNAL_USER_MANAGER_URL',
    'PLT_EXTERNAL_RISK_MANAGER_URL',
    'PLT_EXTERNAL_RISK_SERVICE_URL',
    'PLT_EXTERNAL_ACTIVITIES_URL',
    'PLT_EXTERNAL_METRICS_URL',
    'PLT_EXTERNAL_SCALER_URL',
    'PLT_CONTROL_PLANE_SECRET_KEYS',
    'PLT_ICC_SESSION_SECRET',
    'PLT_FEATURE_CACHE',
    'PLT_FEATURE_CACHE_RECOMMENDATIONS'
  ],

  properties: {
    PLT_APPLICATIONS_VALKEY_CONNECTION_STRING: { type: 'string' },
    PLT_CONTROL_PLANE_DEFAULT_THREADS: { type: 'number', default: 1 },
    PLT_CONTROL_PLANE_DEFAULT_HEAP: { type: 'number', default: 1024 },
    PLT_MACHINIST_URL: { type: 'string' },
    PLT_MACHINIST_PROVIDER: { type: 'string', default: 'k8s' },
    PLT_COMPLIANCE_URL: { type: 'string', default: 'http://compliance.plt.local' },
    PLT_MAIN_SERVICE_URL: { type: 'string', default: 'http://main.plt.local' },
    PLT_EXTERNAL_CRON_URL: { type: 'string' },
    PLT_EXTERNAL_TRAFFIC_INSPECTOR_URL: { type: 'string' },
    PLT_EXTERNAL_USER_MANAGER_URL: { type: 'string' },
    PLT_EXTERNAL_RISK_MANAGER_URL: { type: 'string' },
    PLT_EXTERNAL_RISK_SERVICE_URL: { type: 'string' },
    PLT_EXTERNAL_COMPLIANCE_URL: { type: 'string' },
    PLT_EXTERNAL_ACTIVITIES_URL: { type: 'string' },
    PLT_EXTERNAL_METRICS_URL: { type: 'string' },
    PLT_EXTERNAL_SCALER_URL: { type: 'string' },
    PLT_WORKFLOW_URL: { type: 'string' },
    PLT_APPLICATIONS_CACHE_PROVIDER: { type: 'string', default: 'valkey-oss' },
    PLT_APPLICATIONS_ELASTICACHE_REGION: { type: 'string' },
    PLT_APPLICATIONS_ELASTICACHE_ACCESS_KEY: { type: 'string' },
    PLT_APPLICATIONS_ELASTICACHE_SECRET_KEY: { type: 'string' },
    PLT_APPLICATIONS_ELASTICACHE_CLUSTERID_PREFIX: { type: 'string' },
    PLT_CONTROL_PLANE_SECRET_KEYS: { type: 'string' },
    PLT_CONTROL_PLANE_DB_LOCK_MIN_TIMEOUT: { type: 'number', default: 100 },
    PLT_ICC_SESSION_SECRET: { type: 'string' },
    PLT_FEATURE_CACHE: { type: 'boolean', default: false },
    PLT_FEATURE_CACHE_RECOMMENDATIONS: { type: 'boolean', default: false },
    PLT_FEATURE_SKEW_PROTECTION: { type: 'boolean', default: false },
    // The first version of Lavoratore which reads the context of the deployment, see lib/deployment-context-support.js.
    // An empty value disables the check.
    PLT_SKEW_MIN_LAVORATORE_VERSION: { type: 'string', default: '0.12.1' },
    PLT_SCALER_ALGORITHM_VERSION: { type: 'string', default: 'v1', enum: ['v1', 'v2'] },
    PLT_SKEW_HTTP_GRACE_PERIOD_MS: { type: 'number', default: 1800000 },
    PLT_SKEW_HTTP_MAX_ALIVE_MS: { type: 'number', default: 86400000 },
    PLT_SKEW_WORKFLOW_GRACE_PERIOD_MS: { type: 'number', default: 3600000 },
    PLT_SKEW_WORKFLOW_MAX_ALIVE_MS: { type: 'number', default: 259200000 },
    PLT_SKEW_CHECK_INTERVAL_MS: { type: 'number', default: 60000 },
    PLT_SKEW_CONFIRM_INTERVAL_MS: { type: 'number', default: 5000 },
    PLT_SKEW_TRAFFIC_WINDOW_MS: { type: 'number', default: 1800000 },
    // Window of the per-version request rate shown in the version manager.
    // Shorter than the expiry traffic window so the figure follows a rollout
    // within minutes instead of averaging over the whole expiry window.
    PLT_SKEW_RPS_DISPLAY_WINDOW_MS: { type: 'number', default: 300000 },
    PLT_SKEW_COOKIE_MAX_AGE: { type: 'number', default: 43200 },
    PLT_SKEW_AUTO_CLEANUP: { type: 'boolean', default: false },
    // How a client carries its version. `query` pins by the ?dpl baked into the
    // built assets; `cookie` pins by the __plt_dpl cookie the gateway sets.
    //
    // This is the cluster default: an application may override it, and
    // resolveSkewPolicy takes the override when one is set. It exists because
    // both reasons for needing `cookie` -- a gateway that cannot match query
    // params, or a build platform that cannot stamp the id -- are properties of
    // the cluster or the organisation rather than of a single app.
    //
    // The two are strictly exclusive: query mode emits no cookie rule and sets
    // no cookie, cookie mode emits no query rule. There is NO fallback between
    // them -- a version whose image was not built with its own id as
    // PLT_DEPLOYMENT_ID gets no pinning rule at all and falls through to the
    // active version. That is deliberate (a cookie fallback would be a
    // Kubernetes-only special case an ALB could never honour), but it means
    // query mode only protects apps whose builds pass the id.
    //
    // `query` also has a gateway prerequisite that `cookie` does not: queryParams
    // matching is Extended support in the Gateway API, not Core, so a conformant
    // controller may not implement it (header matching, which cookie mode uses,
    // is Core). Verified on Envoy Gateway v1.4.2. Clusters whose controller
    // lacks it must set `cookie` explicitly.
    PLT_SKEW_DEFAULT_ROUTING_MODE: { type: 'string', default: 'query', enum: ['cookie', 'query'] },
    PLT_METRICS_URL: { type: 'string', default: 'http://metrics.plt.local' },
    PLT_SCALER_URL: { type: 'string', default: 'http://scaler.plt.local' },
    PLT_CRON_URL: { type: 'string', default: 'http://cron.plt.local' },
    PLT_FEATURE_CRON_COORDINATION: { type: 'boolean', default: false },
    // Cluster-wide apps subdomain used to derive an application's public
    // hostname on deploy: `{app-name}.${PLT_APPS_DOMAIN}` (e.g.
    // leads-demo.apps.platformatic.run). Unset on clusters that route by path.
    PLT_APPS_DOMAIN: { type: 'string' }
  }
}

const fastifyEnvOpts = {
  schema,
  confKey: 'env',
  dotenv: true
}

async function envPlugin (app) {
  await app.register(fastifyEnv, fastifyEnvOpts)
  const iccServicesUrls = {
    cron: app.env.PLT_EXTERNAL_CRON_URL,
    trafficInspector: app.env.PLT_EXTERNAL_TRAFFIC_INSPECTOR_URL,
    userManager: app.env.PLT_EXTERNAL_USER_MANAGER_URL,
    riskManager: app.env.PLT_EXTERNAL_RISK_MANAGER_URL,
    riskService: app.env.PLT_EXTERNAL_RISK_SERVICE_URL,
    riskEngine: app.env.PLT_EXTERNAL_RISK_SERVICE_URL,
    compliance: app.env.PLT_EXTERNAL_COMPLIANCE_URL,
    activities: app.env.PLT_EXTERNAL_ACTIVITIES_URL,
    metrics: app.env.PLT_EXTERNAL_METRICS_URL,
    scaler: app.env.PLT_EXTERNAL_SCALER_URL
  }
  app.decorate('iccServicesUrls', iccServicesUrls)
}

module.exports = fp(envPlugin, { name: 'env' })
