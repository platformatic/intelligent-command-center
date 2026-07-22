-- The plan (scheduled_slots) becomes AUTHORITATIVE: enforcement reads it instead of resolving
-- live (see docs/superpowers/specs/2026-07-21-authoritative-scheduled-slots-design.md).
-- Contents are derived and rebuilt wholesale on every mutation and on leader start, and the
-- feature is not in production — TRUNCATE, no backfill (unclamped_value is only knowable by
-- re-running resolution).
TRUNCATE scheduled_slots;

-- The resolver output before the hard-limit clamp; `value` stores the clamped, enforced number.
-- UI annotation only ("8 — limited by max pods; accepted floor was 12"); never read by enforcement.
ALTER TABLE scheduled_slots ADD COLUMN unclamped_value INTEGER NOT NULL;

-- Nothing queries by slot_of_day (the tick reads by slot_start range, the UI by time window).
DROP INDEX idx_scheduled_slots_app_sday;

-- The legacy manual-schedules API had no callers (frontend and all ICC services verified) and
-- no rows in any environment. The user-lifecycle replacement is custom_schedules below.
DROP TABLE scaler_schedules;

-- Custom user schedules: user-created minPods floors (iCal-style recurrence), outranking
-- suggestions in the plan. See docs/superpowers/specs/2026-07-21-custom-schedules-design.md.
CREATE TABLE custom_schedules (
  id             uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  application_id uuid NOT NULL,
  name           VARCHAR(255),
  dtstart        TIMESTAMPTZ NOT NULL,
  dtend          TIMESTAMPTZ NOT NULL,
  rrule          TEXT,
  timezone       VARCHAR(64) NOT NULL DEFAULT 'UTC',
  min_pods       INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active',
  ended_at       TIMESTAMPTZ,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT custom_schedules_min_ge_1 CHECK (min_pods >= 1),
  CONSTRAINT custom_schedules_end_after_start CHECK (dtend > dtstart),
  CONSTRAINT custom_schedules_status CHECK (status IN ('active', 'cancelled'))
);
CREATE INDEX idx_custom_schedules_app_status ON custom_schedules (application_id, status);

-- The plan learns a second owner: a slot's floor comes from a suggestion OR a custom schedule.
ALTER TABLE scheduled_slots ALTER COLUMN suggestion_id DROP NOT NULL;
ALTER TABLE scheduled_slots ADD COLUMN schedule_id uuid REFERENCES custom_schedules(id) ON DELETE CASCADE;
ALTER TABLE scheduled_slots ADD CONSTRAINT scheduled_slots_one_owner
  CHECK (num_nonnulls(suggestion_id, schedule_id) = 1);
