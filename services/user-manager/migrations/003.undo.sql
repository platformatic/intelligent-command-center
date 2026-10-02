ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ALTER COLUMN role DROP DEFAULT;

-- Restore legacy admins from their Default team membership.
UPDATE users SET role = 'admin'
WHERE role = 'user'
  AND id IN (
    SELECT user_id FROM team_members
    WHERE team_id = '00000000-0000-0000-0000-000000000001' AND role = 'admin'
  );
