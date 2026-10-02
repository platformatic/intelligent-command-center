-- One account per email, compared after trim and case folding. Run
-- scripts/audit-duplicate-emails.js before deploying: this migration stops
-- user-manager from starting if duplicates exist.
DO $$
DECLARE
  duplicates TEXT;
BEGIN
  SELECT string_agg(normalized, ', ') INTO duplicates
  FROM (
    SELECT lower(trim(email)) AS normalized
    FROM users
    WHERE email IS NOT NULL
    GROUP BY lower(trim(email))
    HAVING count(*) > 1
  ) d;
  IF duplicates IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate user emails after normalization: %. Run services/user-manager/scripts/audit-duplicate-emails.js and resolve them before upgrading.', duplicates;
  END IF;
END $$;

UPDATE users SET email = lower(trim(email))
WHERE email IS NOT NULL AND email <> lower(trim(email));

CREATE UNIQUE INDEX users_email_normalized_unique ON users (lower(trim(email)))
WHERE email IS NOT NULL;

-- One row per account invitation email. The row is committed with the user
-- and membership, then the email is sent. `sending` marks an attempt in
-- flight; a `sending` row found after a restart becomes `unknown`.
CREATE TABLE invitation_deliveries (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email VARCHAR(255) NOT NULL,
  inviter_name VARCHAR(255),
  status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'unknown')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT invitation_deliveries_user_unique UNIQUE (user_id)
);

CREATE INDEX idx_invitation_deliveries_status ON invitation_deliveries(status);
