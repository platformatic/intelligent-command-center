-- Teams and Watt assignments. Global roles are left unchanged: the
-- existing /authorize keeps working until the Phase 3 release converts them.
CREATE TABLE teams (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  description TEXT,
  all_applications BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE team_members (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role VARCHAR(32) NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT team_members_unique UNIQUE (team_id, user_id)
);

CREATE TABLE team_applications (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  application_id uuid NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT team_applications_unique UNIQUE (team_id, application_id)
);

CREATE INDEX idx_team_members_user ON team_members(user_id);
CREATE INDEX idx_team_applications_application ON team_applications(application_id);

-- The Default team keeps every existing account's Watt access. It has a
-- fixed id so later migrations can find it even if it is renamed.
INSERT INTO teams (id, name, description, all_applications)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  'Default',
  'All Watts. Created on upgrade to keep existing access.',
  true
);

INSERT INTO team_members (team_id, user_id, role)
SELECT '00000000-0000-0000-0000-000000000001', id,
  CASE WHEN role = 'admin' THEN 'admin' ELSE 'viewer' END
FROM users
WHERE role IS DISTINCT FROM 'super-admin';
