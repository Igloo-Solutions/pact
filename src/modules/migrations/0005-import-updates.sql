ALTER TABLE pact.comments ADD COLUMN IF NOT EXISTS legacy_id text;
CREATE UNIQUE INDEX IF NOT EXISTS pact_comments_legacy ON pact.comments(task_id,legacy_id) WHERE legacy_id IS NOT NULL;
