-- The ELU, heap and requests per second of each service, as the max across the services of an
-- application (heap in bytes), next to the pod counts of time_slot_stats and time_window_stats:
-- every time slot with all its time-weighted percentiles, and every time window with the percentile
-- configured for each metric (PLT_SCALER_ELU_PERCENTILE, PLT_SCALER_HEAP_PERCENTILE,
-- PLT_SCALER_RPS_PERCENTILE), averaged over its slots. A metric without values in a slot is NULL.
-- Ids are derived (lib/ids.js), so no default.
CREATE TABLE time_slot_metric_stats (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  slot_of_day INTEGER NOT NULL,
  local_slot_of_day INTEGER NOT NULL,
  elu_min DOUBLE PRECISION,
  elu_max DOUBLE PRECISION,
  elu_p50 DOUBLE PRECISION,
  elu_p75 DOUBLE PRECISION,
  elu_p90 DOUBLE PRECISION,
  elu_p95 DOUBLE PRECISION,
  elu_p99 DOUBLE PRECISION,
  heap_min DOUBLE PRECISION,
  heap_max DOUBLE PRECISION,
  heap_p50 DOUBLE PRECISION,
  heap_p75 DOUBLE PRECISION,
  heap_p90 DOUBLE PRECISION,
  heap_p95 DOUBLE PRECISION,
  heap_p99 DOUBLE PRECISION,
  rps_min DOUBLE PRECISION,
  rps_max DOUBLE PRECISION,
  rps_p50 DOUBLE PRECISION,
  rps_p75 DOUBLE PRECISION,
  rps_p90 DOUBLE PRECISION,
  rps_p95 DOUBLE PRECISION,
  rps_p99 DOUBLE PRECISION,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT time_slot_metric_stats_app_slot_unique UNIQUE (application_id, slot_start)
);

CREATE TABLE time_window_metric_stats (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  slot_of_day INTEGER NOT NULL,
  local_slot_of_day INTEGER NOT NULL,
  local_slot_start TIMESTAMPTZ,
  local_slot_end TIMESTAMPTZ,
  elu DOUBLE PRECISION,
  heap DOUBLE PRECISION,
  rps DOUBLE PRECISION,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT time_window_metric_stats_app_slot_unique UNIQUE (application_id, slot_start)
);
