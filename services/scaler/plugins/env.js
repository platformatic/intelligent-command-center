'use strict'

const fp = require('fastify-plugin')
const fastifyEnv = require('@fastify/env')

// The percentile of the max across services a time window keeps of a metric
// (time_window_metric_stats)
const METRIC_PERCENTILE = {
  type: 'string',
  default: 'p90',
  enum: ['min', 'max', 'p50', 'p75', 'p90', 'p95', 'p99']
}

const schema = {
  type: 'object',
  required: [
    'PLT_ICC_VALKEY_CONNECTION_STRING',
    'PLT_MACHINIST_URL'
  ],
  properties: {
    PLT_CONTROL_PLANE_URL: { type: 'string', default: 'http://control-plane.plt.local' },
    PLT_MAIN_SERVICE_URL: { type: 'string', default: 'http://main.plt.local' },
    PLT_ICC_VALKEY_CONNECTION_STRING: { type: 'string' },
    PLT_METRICS_PROMETHEUS_URL: { type: 'string' },
    PLT_METRICS_TIME_RANGE: { type: 'number', default: 60 }, // in seconds
    PLT_SCALER_DEBOUNCE: { type: 'number', default: 10000 },
    PLT_SCALER_MAX_HISTORY: { type: 'number', default: 10 },
    PLT_SCALER_MAX_CLUSTERS: { type: 'number', default: 5 },
    PLT_SCALER_ELU_THRESHOLD: { type: 'number', default: 0.8 },
    PLT_SCALER_HEAP_THRESHOLD: { type: 'number', default: 0.85 },
    PLT_SCALER_POST_EVAL_WINDOW: { type: 'number', default: 300 },
    PLT_SCALER_COOLDOWN: { type: 'number', default: 15 },
    PLT_SCALER_MIN_PODS_DEFAULT: { type: 'number', default: 1 },
    PLT_SCALER_MAX_PODS_DEFAULT: { type: 'number', default: 10 },
    PLT_SCALER_PERIODIC_TRIGGER: { type: 'number', default: 60 }, // in seconds
    PLT_SCALER_SYNC_K8S: { type: 'number', default: 60 }, // in seconds
    PLT_SCALER_POD_MIN_LABEL: { type: 'string', default: 'icc.platformatic.dev/scaler-min' },
    PLT_SCALER_POD_MIN_DEFAULT_VALUE: { type: 'number', default: 1 },
    PLT_SCALER_POD_MAX_LABEL: { type: 'string', default: 'icc.platformatic.dev/scaler-max' },
    PLT_SCALER_POD_MAX_DEFAULT_VALUE: { type: 'number', default: 10 },
    PLT_MACHINIST_URL: { type: 'string' },
    PLT_MACHINIST_PROVIDER: { type: 'string', default: 'k8s' },
    PLT_SCALER_ALGORITHM_VERSION: { type: 'string', default: 'v1', enum: ['v1', 'v2'] },
    PLT_SCALER_SCALING_DISABLED: { type: 'boolean', default: false },
    PLT_SCALER_DASHBOARD_API_ENABLED: { type: 'boolean', default: false },
    PLT_SCALER_SEED_API_ENABLED: { type: 'boolean', default: false },
    PLT_SCALER_SCHEDULER_ENABLED: { type: 'boolean', default: true },
    PLT_SCALER_SCHEDULER_TICK_MINUTES: { type: 'number', default: 1 },
    PLT_SCALER_TIME_SLOT_MINUTES: { type: 'number', default: 5 },
    PLT_SCALER_TIME_SLOT_TIMEZONE: { type: 'string', default: 'UTC' },
    PLT_SCALER_TIME_WINDOW_MINUTES: { type: 'number', default: 60 },
    PLT_SCALER_PATTERN_PERCENTILE: { type: 'string', default: 'p50', enum: ['min', 'max', 'p50', 'p75', 'p90', 'p95', 'p99'] },
    PLT_SCALER_ELU_PERCENTILE: METRIC_PERCENTILE,
    PLT_SCALER_HEAP_PERCENTILE: METRIC_PERCENTILE,
    PLT_SCALER_RPS_PERCENTILE: METRIC_PERCENTILE,
    PLT_SCALER_PATTERN_PREDICTION_DAYS: { type: 'number', default: 60 },
    // How many PAST occurrences a suggestion surfaces (its distribution, and the calendar highlight).
    // The future side needs no limit — it is already bounded by the forecast horizon above.
    PLT_SCALER_SUGGESTION_OCCURRENCES_LIMIT: { type: 'number', default: 14 },
    PLT_SCALER_WINDOW_CATEGORIES: { type: 'number', default: 5 },
    PLT_SCALER_WINDOW_MIN_PODS: { type: 'number', default: 3 },
    PLT_SCALER_WINDOW_MIN_FRACTION: { type: 'number', default: 0.1 },
    PLT_ICC_SESSION_SECRET: { type: 'string' },

    // Scale down of the applications with Durable Objects, see plugins/durable-objects.js. The time the pods to remove
    // have to drain before the count is lowered: 0 lowers it at once, as without Durable Objects.
    PLT_SCALER_DURABLE_OBJECTS_DRAIN_TIMEOUT_MS: { type: 'number', default: 20000 },
    PLT_SCALER_DURABLE_OBJECTS_DRAIN_POLL_MS: { type: 'number', default: 2000 },
    // After how long a drained pod which the provider did not remove is resumed
    PLT_SCALER_DURABLE_OBJECTS_VERIFY_DELAY_MS: { type: 'number', default: 60000 },
    // How often the drained pods which stayed are looked at, until they are gone or confirmed that they resumed
    PLT_SCALER_DURABLE_OBJECTS_RECONCILE_MS: { type: 'number', default: 10000 },

    // LoadPredictor (v2) - Global config
    PLT_SIGNALS_SCALER_RECONNECT_TIMEOUT_MS: { type: 'number', default: 5000 },
    PLT_SIGNALS_SCALER_READINESS_DELAY_MS: { type: 'number', default: 10000 },
    PLT_SIGNALS_SCALER_HORIZONTAL_TREND_THRESHOLD: { type: 'number', default: 0.2 },
    PLT_SIGNALS_SCALER_PENDING_SCALE_UP_EXPIRY_MS: { type: 'number', default: 60000 },
    PLT_SIGNALS_SCALER_REDEPLOY_TIMEOUT_MS: { type: 'number', default: 2 * 60 * 1000 },
    PLT_SIGNALS_SCALER_INIT_TIMEOUT_MS: { type: 'number', default: 30000 },
    PLT_SIGNALS_SCALER_HORIZON_MULTIPLIER: { type: 'number', default: 1.2 },
    PLT_SIGNALS_SCALER_MIN_HORIZON_MS: { type: 'number', default: 25000 },
    PLT_SIGNALS_SCALER_MAX_HORIZON_MS: { type: 'number', default: 40000 },

    // LoadPredictor - Init timeout tuning
    PLT_SIGNALS_SCALER_INIT_TIMEOUT_WINDOW_SIZE: { type: 'number', default: 5 },
    PLT_SIGNALS_SCALER_INIT_TIMEOUT_STEP_RATE: { type: 'number', default: 0.1 },
    PLT_SIGNALS_SCALER_INIT_TIMEOUT_UP_FACTOR: { type: 'number', default: 1.5 },
    PLT_SIGNALS_SCALER_INIT_TIMEOUT_DOWN_FACTOR: { type: 'number', default: 1.0 },

    // LoadPredictor - Scaling decision parameters
    PLT_SIGNALS_SCALER_SCALE_UP_K: { type: 'number', default: 1.5 },
    PLT_SIGNALS_SCALER_SCALE_UP_MARGIN: { type: 'number', default: 0.1 },
    PLT_SIGNALS_SCALER_SCALE_DOWN_MARGIN: { type: 'number', default: 0.3 },
    PLT_SIGNALS_SCALER_LIVE_METRIC_COUNT: { type: 'number', default: 3 },

    // LoadPredictor - Default app config
    PLT_SIGNALS_SCALER_MAX_SCALE_UP_STEP: { type: 'number', default: 4 },
    PLT_SIGNALS_SCALER_PROCESSING_INIT_TIMEOUT_MS: { type: 'number', default: 1000 },
    PLT_SIGNALS_SCALER_PROCESSING_COOLDOWN_MS: { type: 'number', default: 10000 },
    PLT_SIGNALS_SCALER_INSTANCES_WINDOW_MS: { type: 'number', default: 180000 },

    // LoadPredictor - Cooldowns
    PLT_SIGNALS_SCALER_COOLDOWN_SCALE_UP_AFTER_SCALE_UP_MS: { type: 'number', default: 5000 },
    PLT_SIGNALS_SCALER_COOLDOWN_SCALE_UP_AFTER_SCALE_DOWN_MS: { type: 'number', default: 5000 },
    PLT_SIGNALS_SCALER_COOLDOWN_SCALE_DOWN_AFTER_SCALE_UP_MS: { type: 'number', default: 3 * 60 * 1000 },
    PLT_SIGNALS_SCALER_COOLDOWN_SCALE_DOWN_AFTER_SCALE_DOWN_MS: { type: 'number', default: 60 * 1000 },

    // LoadPredictor - ELU config
    PLT_SIGNALS_SCALER_ELU_WINDOW_MS: { type: 'number', default: 90000 },
    PLT_SIGNALS_SCALER_ELU_SAMPLE_INTERVAL: { type: 'number', default: 1000 },
    PLT_SIGNALS_SCALER_ELU_REDISTRIBUTION_MS: { type: 'number', default: 30000 },
    PLT_SIGNALS_SCALER_ELU_ALPHA_UP: { type: 'number', default: 0.2 },
    PLT_SIGNALS_SCALER_ELU_ALPHA_DOWN: { type: 'number', default: 0.1 },
    PLT_SIGNALS_SCALER_ELU_BETA_UP: { type: 'number', default: 0.12 },
    PLT_SIGNALS_SCALER_ELU_BETA_DOWN: { type: 'number', default: 0.1 },

    // LoadPredictor - Heap config
    PLT_SIGNALS_SCALER_HEAP_WINDOW_MS: { type: 'number', default: 90000 },
    PLT_SIGNALS_SCALER_HEAP_SAMPLE_INTERVAL: { type: 'number', default: 1000 },
    PLT_SIGNALS_SCALER_HEAP_REDISTRIBUTION_MS: { type: 'number', default: 30000 },
    PLT_SIGNALS_SCALER_HEAP_ALPHA_UP: { type: 'number', default: 0.2 },
    PLT_SIGNALS_SCALER_HEAP_ALPHA_DOWN: { type: 'number', default: 0.1 },
    PLT_SIGNALS_SCALER_HEAP_BETA_UP: { type: 'number', default: 0.12 },
    PLT_SIGNALS_SCALER_HEAP_BETA_DOWN: { type: 'number', default: 0.1 },

    // LoadPredictor - Lavoratore saturation config: a metric only the Lavoratore applications
    // send, i.e. how full they are of Durable Objects. The threshold
    // is the one used when the application does not send its own.
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_THRESHOLD: { type: 'number', exclusiveMinimum: 0, default: 0.9 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_WINDOW_MS: { type: 'number', default: 90000 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_SAMPLE_INTERVAL: { type: 'number', default: 1000 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_REDISTRIBUTION_MS: { type: 'number', default: 30000 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_ALPHA_UP: { type: 'number', default: 0.2 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_ALPHA_DOWN: { type: 'number', default: 0.1 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_BETA_UP: { type: 'number', default: 0.12 },
    PLT_SIGNALS_SCALER_LAVORATORE_SATURATION_BETA_DOWN: { type: 'number', default: 0.1 },

    // LoadPredictor - Requests per second config (charts and planner only, not scaling)
    PLT_SIGNALS_SCALER_RPS_WINDOW_MS: { type: 'number', default: 90000 },
    PLT_SIGNALS_SCALER_RPS_SAMPLE_INTERVAL: { type: 'number', default: 1000 },

    // LoadPredictor - Valkey key prefix
    PLT_SIGNALS_SCALER_VALKEY_KEY_PREFIX: { type: 'string', default: 'scaler:' }
  }
}

const fastifyEnvOpts = {
  schema,
  confKey: 'env',
  dotenv: true
}

async function envPlugin (fastify) {
  fastify.register(fastifyEnv, fastifyEnvOpts)
}

module.exports = fp(envPlugin, { name: 'env' })
