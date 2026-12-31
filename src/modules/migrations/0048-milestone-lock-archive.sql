-- Locking a milestone stops new work from joining it, whatever its status; unlocking lets work join again. Archiving
-- puts a closed (reached or dropped) milestone away without changing what it records. Both can be undone, and each
-- change is kept in the milestone's scope history; these columns hold only the current state.
ALTER TABLE pact.milestones ADD COLUMN IF NOT EXISTS locked_at timestamptz;
ALTER TABLE pact.milestones ADD COLUMN IF NOT EXISTS locked_by text;
ALTER TABLE pact.milestones ADD COLUMN IF NOT EXISTS locked_reason text;
ALTER TABLE pact.milestones ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE pact.milestones ADD COLUMN IF NOT EXISTS archived_by text;
DO $$ BEGIN
 ALTER TABLE pact.milestones ADD CONSTRAINT milestones_lock_open CHECK (locked_at IS NULL OR status IN ('planned','active'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
 ALTER TABLE pact.milestones ADD CONSTRAINT milestones_archive_closed CHECK (archived_at IS NULL OR status IN ('reached','dropped'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
