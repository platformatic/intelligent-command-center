-- The OIDC subject an account is bound to, one per account. A verified email
-- claims an invitation once; later logins find the account by (issuer,
-- subject), so a reassigned email address does not reach the old account.
-- An OIDC sub is unique only within its issuer and can be 255 characters.
CREATE TABLE user_identities (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id VARCHAR(64) NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  last_login_at TIMESTAMP,
  UNIQUE (issuer, subject),
  UNIQUE (user_id)
);
