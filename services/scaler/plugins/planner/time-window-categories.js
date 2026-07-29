'use strict'

const fp = require('fastify-plugin')
const errors = require('../../lib/errors')

function validateWindowCategoryConfig ({
  categoryCount,
  minimumCategoryWidthPods,
  minimumCategoryWidthFraction
}) {
  const isCategoryCountValid = Number.isInteger(categoryCount) &&
    categoryCount >= 3 &&
    categoryCount % 2 === 1
  if (!isCategoryCountValid) {
    throw new errors.INVALID_WINDOW_CATEGORY_CONFIG(
      `PLT_SCALER_WINDOW_CATEGORIES must be an odd integer greater than or equal to 3; got ${categoryCount}`
    )
  }

  if (!Number.isFinite(minimumCategoryWidthPods) || minimumCategoryWidthPods < 0) {
    throw new errors.INVALID_WINDOW_CATEGORY_CONFIG(
      `PLT_SCALER_WINDOW_MIN_PODS must be non-negative; got ${minimumCategoryWidthPods}`
    )
  }

  if (!Number.isFinite(minimumCategoryWidthFraction) || minimumCategoryWidthFraction < 0) {
    throw new errors.INVALID_WINDOW_CATEGORY_CONFIG(
      `PLT_SCALER_WINDOW_MIN_FRACTION must be non-negative; got ${minimumCategoryWidthFraction}`
    )
  }
}

// The median is the baseline; p5 and p95 set asymmetric widths around it. A minimum width prevents
// small fluctuations from spanning multiple categories.
// Ceil preserves integer boundaries: `pods < 5.5` and `pods < 6` classify the same pod counts.
function calculateCategoryThresholds (
  { median, p5, p95 },
  { categoryCount, minimumCategoryWidthPods, minimumCategoryWidthFraction }
) {
  const categoryStepsFromBaseline = (categoryCount - 1) / 2
  const minimumCategoryWidth = Math.max(
    minimumCategoryWidthPods,
    minimumCategoryWidthFraction * median
  )
  const lowerCategoryWidth = Math.max(
    minimumCategoryWidth,
    (median - p5) / categoryStepsFromBaseline
  )
  const upperCategoryWidth = Math.max(
    minimumCategoryWidth,
    (p95 - median) / categoryStepsFromBaseline
  )

  const categoryThresholds = []
  for (let i = categoryStepsFromBaseline - 1; i >= 0; i--) {
    categoryThresholds.push(Math.ceil(median - (i + 0.5) * lowerCategoryWidth))
  }
  for (let i = 0; i < categoryStepsFromBaseline; i++) {
    categoryThresholds.push(Math.ceil(median + (i + 0.5) * upperCategoryWidth))
  }
  return categoryThresholds
}

module.exports = fp(async function (app) {
  const { sql, db } = app.platformatic

  const categoryCount = app.env.PLT_SCALER_WINDOW_CATEGORIES
  const minimumCategoryWidthPods = app.env.PLT_SCALER_WINDOW_MIN_PODS
  const minimumCategoryWidthFraction = app.env.PLT_SCALER_WINDOW_MIN_FRACTION

  validateWindowCategoryConfig({
    categoryCount,
    minimumCategoryWidthPods,
    minimumCategoryWidthFraction
  })

  async function getTimeWindowPodPercentiles (applicationId) {
    const [timeWindowPodPercentiles] = await db.query(sql`
      SELECT percentile_cont(0.5)  WITHIN GROUP (ORDER BY pods) AS median,
             percentile_cont(0.05) WITHIN GROUP (ORDER BY pods) AS p5,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY pods) AS p95
      FROM time_window_stats
      WHERE application_id = ${applicationId}
        AND slot_start >= now() - interval '1 year'
    `)
    if (!timeWindowPodPercentiles || timeWindowPodPercentiles.median === null) return null

    return {
      median: Number(timeWindowPodPercentiles.median),
      p5: Number(timeWindowPodPercentiles.p5),
      p95: Number(timeWindowPodPercentiles.p95)
    }
  }

  async function updateTimeWindowTableCategories ({
    applicationId,
    tableName,
    podCountColumn,
    categoryThresholds
  }) {
    const timeWindowCategoryCase = sql`(CASE ${sql.join(
      categoryThresholds.map((threshold, index) => sql`
        WHEN ${sql.ident(podCountColumn)} < ${threshold}::numeric THEN ${index + 1}
      `), sql` `
    )} ELSE ${categoryCount} END)::smallint`

    await db.query(sql`
      UPDATE ${sql.ident(tableName)}
      SET category = ${timeWindowCategoryCase}
      WHERE application_id = ${applicationId}
        AND slot_start >= now() - interval '1 year'
        AND category IS DISTINCT FROM ${timeWindowCategoryCase}
    `)
  }

  async function saveTimeWindowCategoryThresholds (applicationId, categoryThresholds) {
    await app.updateAppPatternConfig(applicationId, {
      categoryThresholds: {
        values: categoryThresholds,
        categoriesCount: categoryCount
      }
    })
  }

  app.decorate('updateTimeWindowCategories', async (applicationId) => {
    const timeWindowPodPercentiles = await getTimeWindowPodPercentiles(applicationId)
    if (!timeWindowPodPercentiles) return null

    const categoryThresholds = calculateCategoryThresholds(
      timeWindowPodPercentiles,
      { categoryCount, minimumCategoryWidthPods, minimumCategoryWidthFraction }
    )

    await Promise.all([
      updateTimeWindowTableCategories({
        applicationId,
        tableName: 'time_window_stats',
        podCountColumn: 'actual_pods',
        categoryThresholds
      }),
      updateTimeWindowTableCategories({
        applicationId,
        tableName: 'time_window_predictions',
        podCountColumn: 'predicted_pods',
        categoryThresholds
      }),
      saveTimeWindowCategoryThresholds(applicationId, categoryThresholds)
    ])

    return categoryThresholds
  })
}, {
  name: 'time-window-categories',
  dependencies: ['env', 'pattern-config']
})
