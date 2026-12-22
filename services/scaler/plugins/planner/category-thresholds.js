'use strict'

const fp = require('fastify-plugin')
const { buildCategoryThresholds } = require('../../lib/planner/category-thresholds')

module.exports = fp(async function (app) {
  const { sql, db } = app.platformatic

  async function getPodWindowCounts (applicationId) {
    const podWindowCounts = await db.query(sql`
      SELECT actual_pods AS pods, count(*) AS windows
      FROM time_window_stats
      WHERE application_id = ${applicationId}
        AND slot_start >= now() - interval '1 year'
        AND actual_pods IS NOT NULL
      GROUP BY 1
      ORDER BY 1
    `)
    return podWindowCounts.map(({ pods, windows }) => ({
      pods: Number(pods),
      windows: Number(windows)
    }))
  }

  app.decorate('updateCategoryThresholds', async (applicationId) => {
    const podWindowCounts = await getPodWindowCounts(applicationId)
    if (podWindowCounts.length === 0) return null

    const categoryThresholds = buildCategoryThresholds(podWindowCounts)

    await app.updateApplicationPatternConfig(applicationId, {
      categoryThresholds: { values: categoryThresholds }
    })
    return categoryThresholds
  })
}, {
  name: 'category-thresholds',
  dependencies: ['pattern-config']
})
