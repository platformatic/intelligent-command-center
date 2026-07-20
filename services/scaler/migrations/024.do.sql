-- Suggestions carry BOTH values: `value` is the floor CLAMPED into the app's hard pod window at
-- generation time (what is offered, accepted and enforced), `unclamped_value` the raw algorithm
-- output it was clamped from (equal when nothing was clamped). Nullable: rows written before this
-- migration recorded no raw value; new writes always populate it.
ALTER TABLE suggestions ADD COLUMN unclamped_value INTEGER;
