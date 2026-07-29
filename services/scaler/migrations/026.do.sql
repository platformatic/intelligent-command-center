-- Suggestion identity describes only the recurring pattern. The same pattern can therefore have
-- the same identity in multiple applications, while open suggestions remain unique per application.

DROP INDEX
  suggestions_one_candidate,
  suggestions_one_active,
  idx_suggestions_identity;

CREATE UNIQUE INDEX suggestions_one_candidate
  ON suggestions (application_id, identity) WHERE status = 'suggested';
CREATE INDEX suggestions_app_identity_status
  ON suggestions (application_id, identity, status);

-- UTC-normalized representations of the cluster wall-clock boundaries. These preserve local
-- calendar values without recalculating them from the real slot timestamps on every read.
ALTER TABLE time_window_stats
  ADD COLUMN local_slot_start TIMESTAMPTZ,
  ADD COLUMN local_slot_end TIMESTAMPTZ;

DROP INDEX idx_time_window_stats_app_slot_lday;
CREATE INDEX idx_time_window_stats_app_local_start
  ON time_window_stats (application_id, local_slot_of_day, local_slot_start, slot_start)
  INCLUDE (pods);

-- Suggestions and user schedules become source entities. The scheduler reads only the
-- universal schedules table and writes the derived scheduled_slots plan.
--
-- This feature is not in production. Existing rows cannot be converted safely in SQL because
-- pattern scopes require runtime timezone and time-window configuration, so clear them.
ALTER TABLE custom_schedules RENAME TO user_schedules;
ALTER TABLE user_schedules
  RENAME CONSTRAINT custom_schedules_min_ge_1 TO user_schedules_min_ge_1;
ALTER TABLE user_schedules
  RENAME CONSTRAINT custom_schedules_status TO user_schedules_status;
ALTER INDEX idx_custom_schedules_app_status
  RENAME TO idx_user_schedules_app_status;

TRUNCATE scheduled_slots, suggestions, user_schedules;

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

CREATE INDEX schedules_app_active
  ON schedules (application_id, is_active, expires_at);

ALTER TABLE suggestions
  ADD COLUMN schedule_id uuid UNIQUE REFERENCES schedules(id) ON DELETE CASCADE,
  ADD COLUMN name VARCHAR(255) NOT NULL,
  DROP CONSTRAINT suggestions_status,
  ADD CONSTRAINT suggestions_status
    CHECK (status IN ('suggested', 'active', 'cancelled'));

ALTER TABLE suggestions
  RENAME COLUMN slot_of_day TO time_window_number;

ALTER TABLE suggestions
  RENAME COLUMN value TO min_pods;

ALTER TABLE suggestions
  RENAME COLUMN unclamped_value TO unclamped_min_pods;

ALTER TABLE suggestions
  RENAME COLUMN until TO expires_at;

ALTER TABLE suggestions
  RENAME CONSTRAINT suggestions_value_ge_1 TO suggestions_min_pods_ge_1;

ALTER TABLE user_schedules
  ADD COLUMN schedule_id uuid NOT NULL UNIQUE REFERENCES schedules(id) ON DELETE CASCADE,
  ADD COLUMN expires_at TIMESTAMPTZ,
  DROP CONSTRAINT custom_schedules_end_after_start,
  DROP COLUMN dtstart,
  DROP COLUMN dtend,
  DROP COLUMN rrule,
  DROP COLUMN timezone;

ALTER TABLE scheduled_slots
  DROP CONSTRAINT scheduled_slots_one_owner,
  DROP CONSTRAINT scheduled_slots_suggestion_id_fkey,
  DROP CONSTRAINT scheduled_slots_schedule_id_fkey,
  DROP COLUMN suggestion_id,
  ALTER COLUMN schedule_id SET NOT NULL,
  ADD CONSTRAINT scheduled_slots_schedule_id_fkey
    FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE;

ALTER TABLE scheduled_slots
  RENAME COLUMN slot_of_day TO time_window_number;

ALTER TABLE scheduled_slots
  RENAME COLUMN value TO min_pods;

ALTER TABLE scheduled_slots
  RENAME COLUMN unclamped_value TO unclamped_min_pods;
