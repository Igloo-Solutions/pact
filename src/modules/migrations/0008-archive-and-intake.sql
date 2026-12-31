-- Documents can be archived: hidden from the wiki, search and intake by default, never deleted.
-- An archived document states why and, when its content moved, which document now carries it.
ALTER TABLE pact.records ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE pact.records ADD COLUMN IF NOT EXISTS archived_reason text;
ALTER TABLE pact.records ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES pact.records(id);
CREATE INDEX IF NOT EXISTS pact_records_active ON pact.records(category,title) WHERE archived_at IS NULL;
