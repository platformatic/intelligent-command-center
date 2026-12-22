-- Back to the old planner's schema. Its rows are gone: its tables come back empty, and so do the suggestions,
-- whose rows the model writes again on its next run.
DROP TABLE application_settings;
DROP TABLE applied_limits;
DROP TABLE schedule_tags;
DROP TABLE tags;
DROP TABLE schedules;
DROP FUNCTION set_schedule_updated_at();

CREATE TABLE schedules (
  id               uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  application_id   uuid NOT NULL,
  min_pods         INTEGER NOT NULL,
  priority         INTEGER NOT NULL,
  keys             TEXT[] NOT NULL DEFAULT '{}',
  starts_at        TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL,
  timezone         VARCHAR(64) NOT NULL,
  rrules           TEXT[] NOT NULL DEFAULT '{}',
  expires_at       TIMESTAMPTZ,
  is_active        BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT schedules_min_pods CHECK (min_pods >= 1),
  CONSTRAINT schedules_duration CHECK (duration_minutes > 0)
);
CREATE INDEX schedules_app_active ON schedules (application_id, is_active, expires_at);

CREATE TABLE user_schedules (
  id             uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  application_id uuid NOT NULL,
  name           VARCHAR(255),
  min_pods       INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active',
  ended_at       TIMESTAMPTZ,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  schedule_id    uuid NOT NULL UNIQUE REFERENCES schedules(id) ON DELETE CASCADE,
  expires_at     TIMESTAMPTZ,
  CONSTRAINT user_schedules_min_ge_1 CHECK (min_pods >= 1),
  CONSTRAINT user_schedules_status CHECK (status IN ('active', 'cancelled'))
);
CREATE INDEX idx_user_schedules_app_status ON user_schedules (application_id, status);

CREATE TABLE scheduled_slots (
  id                 uuid PRIMARY KEY,
  application_id     uuid NOT NULL,
  slot_start         TIMESTAMPTZ NOT NULL,
  slot_end           TIMESTAMPTZ NOT NULL,
  time_window_number INTEGER NOT NULL,
  min_pods           INTEGER NOT NULL,
  created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  unclamped_min_pods INTEGER NOT NULL,
  schedule_id        uuid NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  CONSTRAINT scheduled_slots_slot UNIQUE (application_id, slot_start)
);
CREATE INDEX idx_scheduled_slots_app_slot ON scheduled_slots (application_id, slot_start);

TRUNCATE suggestions;
DROP INDEX suggestions_window_rrule;
ALTER TABLE suggestions RENAME COLUMN min_pods TO unclamped_min_pods;
ALTER TABLE suggestions
  DROP CONSTRAINT suggestions_confidence,
  DROP COLUMN rrule,
  DROP COLUMN confidence,
  DROP COLUMN starts_on,
  ADD COLUMN min_pods INTEGER NOT NULL,
  ADD CONSTRAINT suggestions_min_pods_ge_1 CHECK (min_pods >= 1),
  ADD COLUMN scope_keys TEXT[] NOT NULL,
  ADD COLUMN expires_at TIMESTAMPTZ,
  ADD COLUMN details JSONB NOT NULL,
  ADD COLUMN status TEXT NOT NULL,
  ADD COLUMN accepted_at TIMESTAMPTZ,
  ADD COLUMN ended_at TIMESTAMPTZ,
  ADD COLUMN identity uuid NOT NULL,
  ADD COLUMN distribution JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN schedule_id uuid UNIQUE REFERENCES schedules(id) ON DELETE CASCADE,
  ADD COLUMN name VARCHAR(255) NOT NULL,
  ADD CONSTRAINT suggestions_status CHECK (status IN ('suggested', 'active', 'cancelled'));
CREATE UNIQUE INDEX suggestions_one_candidate
  ON suggestions (application_id, identity) WHERE status = 'suggested';
CREATE INDEX suggestions_app_identity_status
  ON suggestions (application_id, identity, status);

DROP TABLE time_window_decompositions;

ALTER TABLE time_window_stats ADD COLUMN category SMALLINT;

CREATE TABLE time_window_predictions (
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL,
  slot_start TIMESTAMPTZ NOT NULL,
  slot_end TIMESTAMPTZ NOT NULL,
  slot_of_day INTEGER NOT NULL,
  percentile TEXT NOT NULL,
  predicted_pods INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  category SMALLINT,
  CONSTRAINT time_window_predictions_app_slot_unique UNIQUE (application_id, slot_start)
);
CREATE INDEX idx_time_window_predictions_app_slot ON time_window_predictions(application_id, slot_start);
CREATE INDEX idx_time_window_predictions_app_sday ON time_window_predictions(application_id, slot_of_day);
