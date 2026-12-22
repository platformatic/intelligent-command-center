'use strict'

const fp = require('fastify-plugin')
const mergePatternConfig = require('@fastify/deepmerge')({
  mergeArray (options) {
    return (currentArray, updatedArray) => options.clone(updatedArray)
  }
})

async function patternConfigPlugin (app) {
  const defaultTimeWindowMinutes = app.env.PLT_SCALER_TIME_WINDOW_MINUTES
  const configEntity = app.platformatic.entities.applicationPatternConfig

  app.decorate('updateApplicationPatternConfig', async (
    applicationId,
    patternConfigUpdates
  ) => {
    const applicationPatternConfigs = await configEntity.find({
      fields: ['config'],
      where: { applicationId: { eq: applicationId } },
      limit: 1
    })

    const applicationPatternConfig = applicationPatternConfigs[0]
    const patternConfig = applicationPatternConfig?.config ?? {
      timeWindowMinutes: defaultTimeWindowMinutes
    }

    const updatedPatternConfig = mergePatternConfig(
      patternConfig,
      patternConfigUpdates
    )

    return configEntity.save({
      input: {
        applicationId,
        config: updatedPatternConfig
      }
    })
  })
}

module.exports = fp(patternConfigPlugin, {
  name: 'pattern-config',
  dependencies: ['env']
})
