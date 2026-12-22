/// <reference path="../../global.d.ts" />
'use strict'

/** @param {import('fastify').FastifyInstance} app */
module.exports = async function (app) {
  app.get('/config', async (req, res) => {
    const config = [
      { env: 'PLT_FEATURE_CACHE', name: 'Cache', slug: 'cache' },
      { env: 'PLT_FEATURE_CACHE_RECOMMENDATIONS', name: 'Cache Recommendations', slug: 'cache-recommendations' },
      { env: 'PLT_FEATURE_RISK_SERVICE_DUMP', name: 'Risk Service Dump', slug: 'risk-service-dump' },
      { env: 'PLT_FEATURE_FFC', name: 'Fusion, Fission & Cascade', slug: 'fusion-fission-cascade' },
      { env: 'PLT_FEATURE_SKEW_PROTECTION', name: 'Skew Protection', slug: 'skew-protection' },
      { env: 'PLT_FEATURE_INVITE_USERS', name: 'Invite Users', slug: 'invite-users' }
    ]

    const output = {}
    config.forEach((item) => {
      output[item.slug] = !!app.config[item.env]
    })

    output['scaler-algorithm-version'] = app.config.PLT_SCALER_ALGORITHM_VERSION
    output.provider = app.config.PLT_MACHINIST_PROVIDER
    output.workflow = !!app.config.PLT_WORKFLOW_URL
    output['apps-domain'] = app.config.PLT_APPS_DOMAIN
    output['time-format'] = app.config.PLT_ICC_TIME_FORMAT

    return res.send(output)
  })
}
