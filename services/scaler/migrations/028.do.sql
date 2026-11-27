-- The name of a metric was at most 10 characters: "elu", "heap". The metrics
-- which the applications send are named after who sends them, e.g.
-- "lavoratore_saturation".
ALTER TABLE scale_events ALTER COLUMN trigger_metric TYPE VARCHAR(64);
ALTER TABLE metric_snapshots ALTER COLUMN metric_name TYPE VARCHAR(64);
