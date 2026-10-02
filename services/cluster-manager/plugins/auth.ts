import fp from 'fastify-plugin'
import permissionsPlugin from '../../../lib/permissions-plugin.js'

export default fp(async function (app: any) {
  await app.register(permissionsPlugin)
}, { name: 'auth' })
