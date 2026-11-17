-- Durable Objects (Lavoratore) under skew protection: the approval generation
-- of an application grows every time one of its versions becomes active, and
-- the pods running Lavoratore apply their classes under it.
CREATE TABLE approval_generations (
  app_label VARCHAR(255) PRIMARY KEY,
  generation INTEGER NOT NULL DEFAULT 0
);

-- The generation under which a version became active, the progress of the
-- drain of a retiring version, and when its retirement became overdue.
ALTER TABLE version_registry ADD COLUMN approval_generation INTEGER;
ALTER TABLE version_registry ADD COLUMN drain_status JSONB;
ALTER TABLE version_registry ADD COLUMN overdue_at TIMESTAMP;

-- The generation a pod acknowledged: the promotion is delivered until it matches
ALTER TABLE instances ADD COLUMN promoted_generation INTEGER;
