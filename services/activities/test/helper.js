'use strict'

const { join } = require('node:path')
const platformaticDb = require('@platformatic/db')
const fs = require('node:fs')

function setUpEnvironment (env = {}) {
  const defaultEnv = {
    PLT_ACTIVITIES_DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5433/activities'
  }

  Object.assign(process.env, defaultEnv, env)
}

async function startActivities (t, envOverride, activities = []) {
  setUpEnvironment(envOverride)
  // load platformatic.json and use its "openapi" and "graphql" options
  const platformaticJson = JSON.parse(fs.readFileSync(join(__dirname, '..', 'platformatic.json'), 'utf8'))
  const openapi = platformaticJson.db.openapi
  const capability = await platformaticDb.create(join(__dirname, '..'), {
    server: {
      hostname: '127.0.0.1',
      port: 0,
      logger: { level: 'silent' }
    },
    db: {
      connectionString: process.env.PLT_ACTIVITIES_DATABASE_URL,
      graphql: platformaticJson.db.graphql,
      events: false,
      openapi
    },
    migrations: {
      dir: join(__dirname, '..', 'migrations'),
      autoApply: true
    },
    plugins: {
      paths: [{
        path: join(__dirname, '..', 'plugins')
      }, {
        path: join(__dirname, '..', 'routes')
      }]
    }
  })
  await capability.init()
  const app = capability.getApplication()

  t && t.after(async () => {
    await capability.stop()
  })

  const { db, sql } = app.platformatic

  await capability.start()

  await db.query(sql`DELETE FROM "activities"`)
  if (activities.length > 0) {
    await app.platformatic.entities.activity.insert({
      inputs: activities,
      skipAuth: true
    })
  }
  return app
}

async function createActivity (app, activity) {
  const res = await app.platformatic.entities.activity.insert({
    inputs: [activity],
    skipAuth: true
  })
  return res[0]
}

module.exports = {
  startActivities,
  setUpEnvironment,
  createActivity
}
