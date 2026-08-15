DROP INDEX idx_applications_deleted;
ALTER TABLE applications DROP COLUMN deleted_at;
ALTER TABLE applications DROP COLUMN deleted;
