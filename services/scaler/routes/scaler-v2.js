'use strict'

const countStepEventSchema = {
  type: 'object',
  properties: {
    timestamp: { type: 'integer' },
    count: { type: 'integer', minimum: 0 }
  },
  required: ['timestamp', 'count'],
  additionalProperties: false
}

const metricSnapshotSchema = {
  type: 'object',
  properties: {
    history: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          timestamp: { type: 'integer' },
          avg: { type: 'number' },
          // Debug fields, present only when PLT_SCALER_DASHBOARD_API_ENABLED=true.
          stableSum: { type: 'number' },
          stablePodsCount: { type: 'number' },
          smoothedSum: { type: 'number' }
        },
        required: ['timestamp', 'avg'],
        additionalProperties: false
      }
    },
    prediction: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          timestamp: { type: 'integer' },
          avg: { type: 'number' }
        },
        required: ['timestamp', 'avg'],
        additionalProperties: false
      }
    },
    now: { type: 'integer' },
    initTimeoutMs: { type: 'integer' },
    horizonMs: { type: 'integer' },
    threshold: { type: 'number' },
    trendDirection: { type: 'string', enum: ['up', 'horizontal', 'down'] }
  },
  required: ['history', 'prediction', 'now', 'initTimeoutMs', 'horizonMs', 'threshold', 'trendDirection'],
  additionalProperties: false
}

const rpsHistorySchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      timestamp: { type: 'integer' },
      rps: { type: 'number' }
    },
    required: ['timestamp', 'rps'],
    additionalProperties: false
  }
}

module.exports = async function (app) {
  const algorithmVersion = app.env.PLT_SCALER_ALGORITHM_VERSION
  if (algorithmVersion !== 'v2') return

  // Every route in this (encapsulated) plugin reads one application's data.
  app.addHook('preHandler', async (req) => {
    req.assertCan('app:read', req.params.appId)
  })

  app.get('/api/v2/application/:appId/count', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            now: { type: 'integer' },
            initTimeoutMs: { type: 'integer' },
            horizonMs: { type: 'integer' },
            minPods: { type: 'integer', minimum: 0 },
            maxPods: { type: 'integer', minimum: 0 },
            history: { type: 'array', items: countStepEventSchema },
            prediction: { type: 'array', items: countStepEventSchema }
          },
          required: [
            'now', 'initTimeoutMs', 'horizonMs', 'minPods', 'maxPods', 'history', 'prediction'
          ],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const snapshot = await app.signalScalerExecutor.predictor.getAppCountSnapshot(
        appId,
        controller.controllerId
      )
      if (snapshot === null) {
        reply.code(404)
        return { error: 'not found' }
      }
      return snapshot
    }
  })

  app.get('/api/v2/application/:appId/services', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              elu: {
                type: 'object',
                properties: {
                  current: { type: 'number' },
                  predicted: { type: 'number' },
                  threshold: { type: 'number' },
                  overloaded: { type: 'boolean' }
                },
                required: ['current', 'predicted', 'threshold', 'overloaded'],
                additionalProperties: false
              },
              heap: {
                type: 'object',
                properties: {
                  current: { type: 'number' },
                  predicted: { type: 'number' },
                  threshold: { type: 'number' },
                  overloaded: { type: 'boolean' }
                },
                required: ['current', 'predicted', 'threshold', 'overloaded'],
                additionalProperties: false
              },
              rps: {
                type: 'object',
                properties: {
                  current: { type: 'number' }
                },
                required: ['current'],
                additionalProperties: false
              }
            },
            required: ['id'],
            additionalProperties: false
          }
        }
      }
    },
    handler: async (req) => {
      const { appId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const { predictor, requestsPerSecond } = app.signalScalerExecutor
      const summary = await predictor.getAppServicesSummary(appId, controller.controllerId)
      if (!summary) return []

      const serviceIds = summary.map(({ id }) => id)
      const currentRpsByServiceId = await requestsPerSecond.getServicesCurrentRps(
        appId,
        controller.controllerId,
        serviceIds
      )

      const servicesSummary = []
      for (const serviceSummary of summary) {
        const currentRps = currentRpsByServiceId[serviceSummary.id]
        if (currentRps === null) {
          servicesSummary.push(serviceSummary)
          continue
        }
        servicesSummary.push({ ...serviceSummary, rps: { current: currentRps } })
      }
      return servicesSummary
    }
  })

  app.get('/api/v2/application/:appId/services/elu', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            now: { type: 'integer' },
            services: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  history: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        timestamp: { type: 'integer' },
                        avg: { type: 'number' }
                      },
                      required: ['timestamp', 'avg'],
                      additionalProperties: false
                    }
                  }
                },
                required: ['id', 'history'],
                additionalProperties: false
              }
            }
          },
          required: ['now', 'services'],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const result = await app.signalScalerExecutor.predictor.getAllServicesEluHistory(
        appId,
        controller.controllerId
      )
      if (result === null) {
        reply.code(404)
        return { error: 'not found' }
      }
      return result
    }
  })

  // The requests per second coming into the application, through its entrypoints
  app.get('/api/v2/application/:appId/rps', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            now: { type: 'integer' },
            entrypoints: { type: 'array', items: { type: 'string' } },
            history: rpsHistorySchema
          },
          required: ['now', 'entrypoints', 'history'],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const { requestsPerSecond } = app.signalScalerExecutor
      const [entrypoints, applicationRps, computedAt] = await Promise.all([
        requestsPerSecond.getEntrypoints(appId),
        requestsPerSecond.getApplicationRps(appId, controller.controllerId),
        requestsPerSecond.getComputedAt(appId, controller.controllerId)
      ])
      if (applicationRps.length === 0) {
        reply.code(404)
        return { error: 'not found' }
      }
      return { now: computedAt, entrypoints, history: applicationRps }
    }
  })

  app.get('/api/v2/application/:appId/services/rps', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            now: { type: 'integer' },
            services: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  history: rpsHistorySchema
                },
                required: ['id', 'history'],
                additionalProperties: false
              }
            }
          },
          required: ['now', 'services'],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const { predictor, requestsPerSecond } = app.signalScalerExecutor
      const serviceIds = await predictor.getServices(appId, controller.controllerId)
      const [rpsByServiceId, computedAt] = await Promise.all([
        requestsPerSecond.getServicesRps(appId, controller.controllerId, serviceIds),
        requestsPerSecond.getComputedAt(appId, controller.controllerId)
      ])

      const services = []
      for (const [serviceId, serviceRps] of Object.entries(rpsByServiceId)) {
        if (serviceRps.length === 0) continue
        services.push({ id: serviceId, history: serviceRps })
      }
      if (services.length === 0) {
        reply.code(404)
        return { error: 'not found' }
      }
      return { now: computedAt, services }
    }
  })

  app.get('/api/v2/application/:appId/service/:serviceId/rps', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' },
          serviceId: { type: 'string', minLength: 1 }
        },
        required: ['appId', 'serviceId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            now: { type: 'integer' },
            history: rpsHistorySchema
          },
          required: ['now', 'history'],
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId, serviceId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const { predictor, requestsPerSecond } = app.signalScalerExecutor
      const serviceIds = await predictor.getServices(appId, controller.controllerId)
      if (!serviceIds.includes(serviceId)) {
        reply.code(404)
        return { error: 'not found' }
      }

      const [rpsByServiceId, computedAt] = await Promise.all([
        requestsPerSecond.getServicesRps(appId, controller.controllerId, [serviceId]),
        requestsPerSecond.getComputedAt(appId, controller.controllerId)
      ])
      const serviceRps = rpsByServiceId[serviceId]
      if (serviceRps.length === 0) {
        reply.code(404)
        return { error: 'not found' }
      }
      return { now: computedAt, history: serviceRps }
    }
  })

  app.get('/api/v2/application/:appId/service/:serviceId/instances/metrics', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' },
          serviceId: { type: 'string', minLength: 1 }
        },
        required: ['appId', 'serviceId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              podId: { type: 'string' },
              startedAt: { type: 'integer' },
              overloaded: { type: 'boolean' },
              elu: {
                type: 'object',
                properties: {
                  current: { type: ['number', 'null'] },
                  history: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        timestamp: { type: 'integer' },
                        value: { type: 'number' }
                      },
                      required: ['timestamp', 'value'],
                      additionalProperties: false
                    }
                  }
                },
                required: ['current', 'history'],
                additionalProperties: false
              },
              heap: {
                type: 'object',
                properties: {
                  current: { type: ['number', 'null'] },
                  history: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        timestamp: { type: 'integer' },
                        value: { type: 'number' }
                      },
                      required: ['timestamp', 'value'],
                      additionalProperties: false
                    }
                  }
                },
                required: ['current', 'history'],
                additionalProperties: false
              }
            },
            required: ['podId', 'startedAt', 'overloaded', 'elu', 'heap'],
            additionalProperties: false
          }
        }
      }
    },
    handler: async (req, reply) => {
      const { appId, serviceId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const result = await app.signalScalerExecutor.predictor.getInstancesMetricsByPod(
        appId,
        controller.controllerId,
        serviceId
      )
      if (result === null) {
        reply.code(404)
        return { error: 'not found' }
      }
      return Object.entries(result)
        .map(([podId, pod]) => ({ podId, ...pod }))
        .sort((a, b) => {
          if (a.overloaded !== b.overloaded) {
            return a.overloaded ? -1 : 1
          }
          return a.startedAt - b.startedAt
        })
    }
  })

  app.get('/api/v2/application/:appId/service/:serviceId/metrics', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' },
          serviceId: { type: 'string', minLength: 1 }
        },
        required: ['appId', 'serviceId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            elu: metricSnapshotSchema,
            heap: metricSnapshotSchema,
            lavoratore_saturation: metricSnapshotSchema
          },
          additionalProperties: false
        }
      }
    },
    handler: async (req, reply) => {
      const { appId, serviceId } = req.params
      const { versionLabel } = req.query

      const controller = await app.getDashboardController(appId, versionLabel)
      const snapshot = await app.signalScalerExecutor.predictor.getServiceMetricsSnapshot(
        appId,
        controller.controllerId,
        serviceId
      )
      if (!snapshot || (snapshot.elu === null && snapshot.heap === null)) {
        reply.code(404)
        return { error: 'not found' }
      }
      const response = {}
      if (snapshot.elu !== null) response.elu = snapshot.elu
      if (snapshot.heap !== null) response.heap = snapshot.heap
      if (snapshot.lavoratore_saturation) response.lavoratore_saturation = snapshot.lavoratore_saturation
      return response
    }
  })

  app.get('/api/v2/application/:appId/pods/health', {
    schema: {
      params: {
        type: 'object',
        properties: {
          appId: { type: 'string', format: 'uuid' }
        },
        required: ['appId']
      },
      querystring: {
        type: 'object',
        properties: { versionLabel: { type: 'string', minLength: 1 } },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            servicesCount: { type: 'integer', minimum: 0 },
            pods: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                properties: {
                  startedAt: { type: 'integer' },
                  // Each application of the pod by its id: healthy while its ELU and heap are under their thresholds,
                  // null without metrics yet
                  healthyByServiceId: {
                    type: 'object',
                    additionalProperties: { type: ['boolean', 'null'] }
                  }
                },
                required: ['startedAt', 'healthyByServiceId'],
                additionalProperties: false
              }
            }
          },
          required: ['servicesCount', 'pods'],
          additionalProperties: false
        }
      }
    },
    handler: async (req) => {
      const { appId } = req.params
      const { versionLabel } = req.query
      const controller = await app.getDashboardController(appId, versionLabel)
      return app.signalScalerExecutor.predictor.getPodsHealth(
        appId,
        controller.controllerId
      )
    }
  })
}
