-- The planner is rewritten around schedules: what the user (or a deploy) sets, or a suggestion applied, is a
-- schedule, the only thing that runs. The old planner's schedules, user schedules and pre-generated slots go.
-- These features are not in production: their rows cannot be converted, so they are cleared.

-- The model's decomposition of each time window: the baseline, the effects on it and its state
-- between runs.
CREATE TABLE time_window_decompositions (
  id                 uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  application_id     uuid NOT NULL,
  time_window_number INTEGER NOT NULL,
  baseline           JSONB NOT NULL,
  effects            JSONB NOT NULL,
  model_state        JSONB NOT NULL,
  updated_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT time_window_decompositions_window UNIQUE (application_id, time_window_number)
);

-- Suggestions are the model's output only, one row per scope (its rrule) and time window: nothing marks one as
-- taken. The model writes them again on its next run. Its pods: the model's own (the former
-- unclamped_min_pods, now min_pods: nothing clamps them any more).
TRUNCATE suggestions;
DROP INDEX suggestions_one_candidate, suggestions_app_identity_status;
ALTER TABLE suggestions
  DROP COLUMN min_pods,
  DROP COLUMN identity,
  DROP COLUMN scope_keys,
  DROP COLUMN name,
  DROP COLUMN details,
  DROP COLUMN distribution,
  DROP COLUMN expires_at,
  DROP COLUMN status,
  DROP COLUMN accepted_at,
  DROP COLUMN ended_at,
  DROP COLUMN schedule_id,
  ADD COLUMN rrule TEXT NOT NULL,
  ADD COLUMN confidence TEXT NOT NULL,
  ADD COLUMN starts_on DATE NOT NULL,
  ADD CONSTRAINT suggestions_confidence CHECK (confidence IN ('high', 'medium', 'low'));
ALTER TABLE suggestions RENAME COLUMN unclamped_min_pods TO min_pods;
CREATE UNIQUE INDEX suggestions_window_rrule ON suggestions (application_id, time_window_number, rrule);

DROP TABLE scheduled_slots;
DROP TABLE user_schedules;
DROP TABLE schedules;

-- Nothing reads the model's per-day predictions: the suggestions come from the decomposition.
DROP TABLE time_window_predictions;

-- Nothing reads a past window's category: the planner works out its colour from its pods and the thresholds.
ALTER TABLE time_window_stats DROP COLUMN category;

-- A schedule: pods for some hours, from its first occurrence (start, local in time_zone), repeating by its
-- recurrence (RRULE/EXDATE lines). ends_at: when it stops counting (the end of its last
-- occurrence, or the moment it was deleted); null: never. name: the user's, or generated from its days and hours.
-- position: its priority in its application, 1 the top: where schedules meet, the higher one wins (then
-- more pods); the scaler places a new one by the placement it is created with and re-sorts the priorities
-- when the user reorders them. source: where it came from, 'suggestion' (a suggestion applied) or 'user' (set by a user or a deploy).
CREATE TABLE schedules (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id   uuid NOT NULL,
  name             VARCHAR(255) NOT NULL,
  pods             INTEGER NOT NULL CHECK (pods >= 1),
  position         INTEGER NOT NULL,
  source           VARCHAR(16) NOT NULL DEFAULT 'user',
  start            TEXT NOT NULL CHECK (start ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$'),
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 1440),
  time_zone        VARCHAR(64) NOT NULL,
  recurrence       TEXT[] NOT NULL DEFAULT '{}',
  ends_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT schedules_source CHECK (source IN ('user', 'suggestion'))
);
CREATE INDEX schedules_application_ends_at ON schedules (application_id, ends_at);
CREATE INDEX schedules_ends_at ON schedules (ends_at);

-- updated_at: when a schedule last changed. The plan enforcer rebuilds the plan of an application whose schedules
-- changed after it was built, even when no instance told it.
CREATE FUNCTION set_schedule_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = clock_timestamp();
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
CREATE TRIGGER schedules_updated_at BEFORE UPDATE ON schedules
  FOR EACH ROW EXECUTE FUNCTION set_schedule_updated_at();

-- Tags, as GitHub's labels: an application's own set, shared by its schedules, a schedule carrying any of them. A
-- tag's name is unique in its application whatever its case.
CREATE TABLE tags (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL,
  name           VARCHAR(50) NOT NULL,
  color          VARCHAR(16)
);
CREATE UNIQUE INDEX tags_application_name ON tags (application_id, lower(name));

CREATE TABLE schedule_tags (
  schedule_id uuid NOT NULL REFERENCES schedules(id),
  tag_id      uuid NOT NULL REFERENCES tags(id),
  PRIMARY KEY (schedule_id, tag_id)
);
CREATE INDEX schedule_tags_tag ON schedule_tags (tag_id);

-- The record of the past: per time window, the minimum the plan enforcer applied and the schedule
-- it came from (null: only the application's own minimum).
CREATE TABLE applied_limits (
  application_id uuid NOT NULL,
  window_start   TIMESTAMPTZ NOT NULL,
  min_pods       INTEGER NOT NULL,
  schedule_id    uuid REFERENCES schedules(id),
  PRIMARY KEY (application_id, window_start)
);

-- An application's autoscaler settings, in two parts: `live_settings` and `planner_settings` hold only the ones it
-- changed from the defaults (a missing key uses the default). An application without a row uses all the defaults.
CREATE TABLE application_settings (
  application_id   uuid PRIMARY KEY,
  live_settings    JSONB NOT NULL DEFAULT '{}',
  planner_settings JSONB NOT NULL DEFAULT '{}'
);
