'use strict'

const fp = require('fastify-plugin')
const { LRUCache } = require('lru-cache')
const { request } = require('undici')
const permissions = require('../../../../lib/permissions')
const { PermissionDeniedError } = require('../../../../lib/errors')

// Permission checks for the routes `main` serves itself. `req.user` is the
// principal set by the authorization plugin. A request without one (internal
// secret, machine route) was already scoped by the gateway strategy.
async function plugin (app) {
  const controlPlaneUrl = app.config.PLT_CONTROL_PLANE_URL
  const namesCache = new LRUCache({ max: 1024, ttl: 30_000 })

  app.decorateRequest('can', function (permission, applicationId) {
    if (!this.user) return true
    return permissions.can(this.user, permission, applicationId)
  })

  app.decorateRequest('assertCan', function (permission, applicationId) {
    if (!this.can(permission, applicationId)) {
      throw new PermissionDeniedError(permission, applicationId ?? '*')
    }
  })

  // Workflow routes address a Watt by name. Resolved without x-user, so the
  // lookup itself is not filtered; the caller's grant is checked afterwards.
  app.decorate('applicationIdByName', async (name) => {
    const cached = namesCache.get(name)
    if (cached !== undefined) return cached

    const { statusCode, body } = await request(`${controlPlaneUrl}/applications/`, {
      query: { 'where.name.eq': name, 'where.deleted.eq': 'false', limit: '1', fields: 'id' }
    })
    if (statusCode !== 200) {
      await body.dump()
      throw new Error(`Failed to resolve application ${name}: control-plane responded ${statusCode}`)
    }
    const rows = await body.json()
    const id = rows[0]?.id ?? null
    namesCache.set(name, id)
    return id
  })

  app.addHook('onClose', async () => {
    namesCache.clear()
  })
}

module.exports = fp(plugin, {
  name: 'permissions',
  dependencies: ['config']
})
