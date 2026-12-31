CREATE TABLE IF NOT EXISTS pact.teams (
  id uuid PRIMARY KEY, handle text NOT NULL UNIQUE, name text NOT NULL,
  description text NOT NULL DEFAULT '', archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0), created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS pact.team_members (
  team_id uuid NOT NULL REFERENCES pact.teams(id), member_id text NOT NULL, -- users.id::text or pact.agents.id::text
  added_by text NOT NULL, added_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (team_id, member_id));
CREATE INDEX IF NOT EXISTS team_members_member ON pact.team_members(member_id, team_id);
CREATE INDEX IF NOT EXISTS tasks_available_to ON pact.tasks USING gin ((data->'availableTo')) WHERE NOT archived;
