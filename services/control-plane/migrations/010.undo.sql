ALTER TABLE instances DROP COLUMN promoted_generation;
ALTER TABLE version_registry DROP COLUMN overdue_at;
ALTER TABLE version_registry DROP COLUMN drain_status;
ALTER TABLE version_registry DROP COLUMN approval_generation;
DROP TABLE approval_generations;
