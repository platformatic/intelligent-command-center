-- Retire the global admin role. Ships with the grant-aware /authorize.

-- Reconcile the Default team with users added or changed since 002.
INSERT INTO team_members (team_id, user_id, role)
SELECT '00000000-0000-0000-0000-000000000001', id,
  CASE WHEN role = 'admin' THEN 'admin' ELSE 'viewer' END
FROM users
WHERE role IS DISTINCT FROM 'super-admin'
  AND EXISTS (SELECT 1 FROM teams WHERE id = '00000000-0000-0000-0000-000000000001')
ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role;

-- Super-admins get every right from their global role.
DELETE FROM team_members
WHERE team_id = '00000000-0000-0000-0000-000000000001'
  AND user_id IN (SELECT id FROM users WHERE role = 'super-admin');

UPDATE users SET role = 'user' WHERE role IS DISTINCT FROM 'super-admin';

-- NOT NULL lives in the CHECK so generated routes keep `role` optional and
-- the default applies.
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'user';
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IS NOT NULL AND role IN ('super-admin', 'user'));
