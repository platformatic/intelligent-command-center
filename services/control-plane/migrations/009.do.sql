-- A per-application routing generation, so a route plan can be ordered against
-- the state it was built from rather than against a clock.
--
-- The problem it replaces: plans were stamped with the emitter's wall clock at
-- construction. That is not an ordering of desired state -- a plan built from an
-- older snapshot but emitted later carries the higher number and wins, which is
-- precisely the stale-plan case the stamp was meant to refuse. Replica clocks can
-- also disagree, and two emissions can collide in the same millisecond.
--
-- A counter incremented under the caller's per-application advisory lock, NOT a
-- sequence. A sequence assigns at statement time, not at commit time, so commit
-- order can invert allocation order: two transitions take 20 and 21, the holder
-- of 21 commits first, and a reader afterwards sees MAX 21 either way. Two
-- distinct route states then compare equal and are free to overwrite each other.
-- Incrementing a row under the same lock that serializes the transition makes the
-- generation follow commit order by construction.
CREATE TABLE routing_generations (
  app_label VARCHAR(255) PRIMARY KEY,
  generation BIGINT NOT NULL DEFAULT 0
);

-- Seeded from the labels that already exist, so an application deployed before
-- this migration starts at 1 rather than at "no generation", which the provider
-- reads as an unordered listener.
INSERT INTO routing_generations (app_label, generation)
  SELECT DISTINCT app_label, 1 FROM version_registry
  ON CONFLICT (app_label) DO NOTHING;
