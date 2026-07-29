TRUNCATE scheduled_slots, suggestions, user_schedules, schedules;

ALTER TABLE scheduled_slots
  RENAME COLUMN time_window_number TO slot_of_day;

ALTER TABLE scheduled_slots
  RENAME COLUMN min_pods TO value;

ALTER TABLE scheduled_slots
  RENAME COLUMN unclamped_min_pods TO unclamped_value;

ALTER TABLE scheduled_slots
  DROP CONSTRAINT scheduled_slots_schedule_id_fkey,
  ALTER COLUMN schedule_id DROP NOT NULL,
  ADD CONSTRAINT scheduled_slots_schedule_id_fkey
    FOREIGN KEY (schedule_id) REFERENCES user_schedules(id) ON DELETE CASCADE,
  ADD COLUMN suggestion_id uuid REFERENCES suggestions(id) ON DELETE CASCADE,
  ADD CONSTRAINT scheduled_slots_one_owner
    CHECK (num_nonnulls(suggestion_id, schedule_id) = 1);

ALTER TABLE suggestions
  DROP CONSTRAINT suggestions_status,
  ADD CONSTRAINT suggestions_status
    CHECK (status IN ('suggested', 'active', 'cancelled', 'expired'));

ALTER TABLE suggestions
  RENAME CONSTRAINT suggestions_min_pods_ge_1 TO suggestions_value_ge_1;

ALTER TABLE suggestions
  RENAME COLUMN expires_at TO until;

ALTER TABLE suggestions
  RENAME COLUMN time_window_number TO slot_of_day;

ALTER TABLE suggestions
  RENAME COLUMN min_pods TO value;

ALTER TABLE suggestions
  RENAME COLUMN unclamped_min_pods TO unclamped_value;

ALTER TABLE suggestions
  DROP COLUMN name,
  DROP COLUMN schedule_id;

ALTER TABLE user_schedules
  ADD COLUMN dtstart TIMESTAMPTZ NOT NULL,
  ADD COLUMN dtend TIMESTAMPTZ NOT NULL,
  ADD COLUMN rrule TEXT,
  ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  ADD CONSTRAINT user_schedules_end_after_start CHECK (dtend > dtstart),
  DROP COLUMN expires_at,
  DROP COLUMN schedule_id;

ALTER TABLE user_schedules
  RENAME CONSTRAINT user_schedules_min_ge_1 TO custom_schedules_min_ge_1;
ALTER TABLE user_schedules
  RENAME CONSTRAINT user_schedules_end_after_start TO custom_schedules_end_after_start;
ALTER TABLE user_schedules
  RENAME CONSTRAINT user_schedules_status TO custom_schedules_status;
ALTER INDEX idx_user_schedules_app_status
  RENAME TO idx_custom_schedules_app_status;
ALTER TABLE user_schedules RENAME TO custom_schedules;

DROP TABLE schedules;

DROP INDEX idx_time_window_stats_app_local_start;
CREATE INDEX idx_time_window_stats_app_slot_lday
  ON time_window_stats (application_id, local_slot_of_day);

ALTER TABLE time_window_stats
  DROP COLUMN local_slot_end,
  DROP COLUMN local_slot_start;

DROP INDEX
  suggestions_app_identity_status,
  suggestions_one_candidate;

CREATE UNIQUE INDEX suggestions_one_candidate ON suggestions (identity) WHERE status = 'suggested';
CREATE UNIQUE INDEX suggestions_one_active    ON suggestions (identity) WHERE status = 'active';
CREATE INDEX idx_suggestions_identity ON suggestions (identity);
