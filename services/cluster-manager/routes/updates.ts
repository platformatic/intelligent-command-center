/** @param {import('fastify').FastifyInstance} app */
import errors from '../../../lib/errors.js'

export default async function (app, opts) {
  app.get('/updates', {
    handler: async (req) => {
      if (req.allowedApplicationIds() !== '*') {
        throw new errors.PermissionDeniedError('app:read', '*')
      }
      const newRecommendations = await app.platformatic.entities.recommendation.find({
        where: { status: { eq: 'new' } },
        limit: 1
      })

      if (newRecommendations.length === 0) {
        // Kick-off async optimization, a system write for a user
        if (req.can('system:write')) {
          await app.optimizeAndRecommend({}, { req })
        }
        return { serviceName: 'cluster-manager', updates: [] }
      }
      return {
        serviceName: 'cluster-manager',
        updates: [{
          type: 'new-recommendation',
          count: newRecommendations[0].count
        }]
      }
    }
  })
}
