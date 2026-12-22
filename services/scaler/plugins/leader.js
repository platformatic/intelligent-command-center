'use strict'

const fp = require('fastify-plugin')
const createLeaderElector = require('../../../lib/leader')

// Notification channel names
const CHANNEL_REACTIVE_SCALER = 'trigger_scaler'
const CHANNEL_SIGNAL_SCALER = 'trigger_signal_scaler'
const CHANNEL_APPLICATION_PLAN = 'update_app_plan'
const CHANNEL_SUGGESTIONS_AUTO_APPLY = 'auto_apply_suggestions'

async function plugin (app) {
  const lock = Number(process.env.PLT_SCALER_LOCK) || 4242
  const poll = Number(process.env.PLT_SCALER_LEADER_POLL) || 10000
  const { db } = app.platformatic
  let isLeader = false

  const startPeriodicServices = () => {
    // Start periodic scaler V1 trigger if available
    if (app.startScalerTrigger) {
      app.startScalerTrigger()
    }

    // Start periodic signal scaler trigger if available
    if (app.startScalerV2Trigger) {
      app.startScalerV2Trigger()
    }

    // Start K8s sync if available
    if (app.startK8sSync) {
      app.startK8sSync()
    }

    // Start the plan enforcer if available
    if (app.startPlanEnforcer) {
      app.startPlanEnforcer()
    }

    if (app.startPredictionUpdates) {
      app.startPredictionUpdates()
    }
  }

  const stopPeriodicServices = () => {
    // Stop periodic scaler V1 trigger if available
    if (app.stopScalerTrigger) {
      app.stopScalerTrigger()
    }

    // Stop periodic signal scaler trigger if available
    if (app.stopScalerV2Trigger) {
      app.stopScalerV2Trigger()
    }

    // Stop K8s sync if available
    if (app.stopK8sSync) {
      app.stopK8sSync()
    }

    // Stop the plan enforcer if available
    if (app.stopPlanEnforcer) {
      app.stopPlanEnforcer()
    }

    if (app.stopPredictionUpdates) {
      app.stopPredictionUpdates()
    }
  }

  // Create leader elector with multiple notification channels
  const leaderElector = createLeaderElector({
    db,
    lock,
    poll,
    channels: [
      {
        channel: CHANNEL_REACTIVE_SCALER,
        onNotification: (payload) => {
          // Delegate notification handling to v1 reactive scaler if available
          if (app.scalerExecutor && app.scalerExecutor.checkScalingOnAlert) {
            return app.scalerExecutor.checkScalingOnAlert(payload)
          }
        }
      },
      {
        channel: CHANNEL_SIGNAL_SCALER,
        onNotification: (payload) => {
          // Delegate notification handling to v2 signal scaler if available
          if (app.signalScalerExecutor && app.signalScalerExecutor.checkScalingOnSignals) {
            return app.signalScalerExecutor.checkScalingOnSignals(payload)
          }
        }
      },
      {
        channel: CHANNEL_APPLICATION_PLAN,
        onNotification: ({ applicationId, isPlanChanged }) => {
          // Plans live in the leader's memory: a change to schedules (the plan), or to the hard limits (its
          // clamp), saved on another instance arrives here. Not awaited, so the next notifications are not held; it
          // never rejects.
          if (!app.updateApplicationPlan) {
            return
          }
          if (isPlanChanged === false) {
            app.enforceCurrentApplicationPlan(applicationId)
          } else {
            app.updateApplicationPlan(applicationId)
          }
        }
      },
      {
        channel: CHANNEL_SUGGESTIONS_AUTO_APPLY,
        onNotification: ({ applicationId }) => {
          // A model run or a settings save on another instance: only the leader applies. Not awaited, like the plan's.
          if (!app.autoApplySuggestions) {
            return
          }
          app.autoApplySuggestions(applicationId)
            .catch((err) => app.log.error({ err, applicationId }, 'suggestions auto-apply failed'))
        }
      }
    ],
    log: app.log,
    onLeadershipChange: async (newIsLeader) => {
      if (newIsLeader !== isLeader) {
        isLeader = newIsLeader
        app.log.info({ isLeader }, 'Leadership status changed')
        if (isLeader) {
          startPeriodicServices()
        } else {
          stopPeriodicServices()
        }
      }
    }
  })

  app.addHook('onClose', async () => {
    await leaderElector.stop()
  })

  app.decorate('notifyScaler', async function (podId, serviceId) {
    await leaderElector.notify({ podId, serviceId }, CHANNEL_REACTIVE_SCALER)
  })

  app.decorate('notifySignalScaler', async function (applicationId, controllerId) {
    await leaderElector.notify({ applicationId, controllerId }, CHANNEL_SIGNAL_SCALER)
  })

  app.decorate('notifyApplicationPlanUpdate', async function (applicationId, isPlanChanged = true) {
    await leaderElector.notify({ applicationId, isPlanChanged }, CHANNEL_APPLICATION_PLAN)
  })

  app.decorate('notifySuggestionsAutoApply', async function (applicationId) {
    await leaderElector.notify({ applicationId }, CHANNEL_SUGGESTIONS_AUTO_APPLY)
  })

  app.decorate('isScalerLeader', function () {
    return isLeader
  })

  leaderElector.start()
}

module.exports = fp(plugin, {
  name: 'leader',
  dependencies: [
    'env',
    'scaler-executor',
    'k8s-sync',
    'plan-enforcer',
    'pattern-predictor',
    'suggestions'
  ]
})
