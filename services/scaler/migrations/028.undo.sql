ALTER TABLE metric_snapshots ALTER COLUMN metric_name TYPE VARCHAR(10) USING left(metric_name, 10);
ALTER TABLE scale_events ALTER COLUMN trigger_metric TYPE VARCHAR(10) USING left(trigger_metric, 10);
