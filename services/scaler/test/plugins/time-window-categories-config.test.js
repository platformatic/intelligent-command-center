'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fastify = require('fastify')
const fp = require('fastify-plugin')
const timeWindowCategoriesPlugin = require('../../plugins/planner/time-window-categories')

const DEFAULT_ENV = {
  PLT_SCALER_WINDOW_CATEGORIES: 5,
  PLT_SCALER_WINDOW_MIN_PODS: 3,
  PLT_SCALER_WINDOW_MIN_FRACTION: 0.1
}

async function buildApp (t, env) {
  const app = fastify()
  t.after(() => app.close())
  app.decorate('platformatic', {})
  app.register(fp(async function (app) {
    app.decorate('env', { ...DEFAULT_ENV, ...env })
  }, { name: 'env' }))
  app.register(fp(async function (app) {
    app.decorate('updateAppPatternConfig', async () => {})
  }, { name: 'pattern-config' }))
  app.register(timeWindowCategoriesPlugin)
  await app.ready()
  return app
}

test('validates the window category configuration', async (t) => {
  const invalidConfigs = [
    { PLT_SCALER_WINDOW_CATEGORIES: 4 },
    { PLT_SCALER_WINDOW_CATEGORIES: 1 },
    { PLT_SCALER_WINDOW_MIN_PODS: -1 },
    { PLT_SCALER_WINDOW_MIN_FRACTION: -0.1 }
  ]

  for (const invalidConfig of invalidConfigs) {
    await assert.rejects(
      buildApp(t, invalidConfig),
      (error) => error.code === 'PLT_SCALER_INVALID_WINDOW_CATEGORY_CONFIG'
    )
  }
})
