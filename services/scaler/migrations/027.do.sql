-- The signals/alerts history views filter by application (or pod) and return
-- the newest rows first, e.g. WHERE application_id = ? ORDER BY created_at
-- DESC LIMIT N. The existing single-column indexes let Postgres filter, but
-- it must then sort every matching row by created_at, which is expensive for
-- a busy application (signals and alerts are produced continuously under
-- load). Composite indexes ordered by created_at DESC serve the filter and
-- the ordering together, so the LIMIT is satisfied by an index range scan
-- with no sort.

-- v2 signals history: /signals?where.applicationId.eq=..&orderby.createdAt=desc
CREATE INDEX idx_signals_application_id_created_at
  ON signals (application_id, created_at DESC);

-- v1 signals history (alerts): /alerts?where.applicationId.eq=..&orderby.createdAt=desc
CREATE INDEX idx_alerts_application_id_created_at
  ON alerts (application_id, created_at DESC);

-- Pod detail signals: /alerts?where.applicationId.eq=..&where.podId.eq=..&orderby.createdAt=desc
CREATE INDEX idx_alerts_pod_id_created_at
  ON alerts (pod_id, created_at DESC);
