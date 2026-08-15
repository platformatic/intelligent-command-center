ALTER TABLE applications
  ADD COLUMN deleted BOOLEAN DEFAULT false,
  ADD COLUMN deleted_at TIMESTAMP;

CREATE INDEX idx_applications_deleted ON applications(deleted);
