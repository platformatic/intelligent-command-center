/* The callback of a job can acknowledge the dispatch and report the actual
   execution result later (out of band). These columns keep that result on the
   run record, distinct from the callback response recorded at dispatch time. */
ALTER TABLE messages
  ADD COLUMN result_reported_at TIMESTAMP,
  ADD COLUMN result_success BOOLEAN,
  ADD COLUMN result_body TEXT;
