-- A POC's title and description can be edited. metadata_version counts those edits so pocs.update can
-- refuse a stale write; it is separate from current_revision, which counts checked-in versions of the files.
ALTER TABLE pact.pocs ADD COLUMN IF NOT EXISTS metadata_version integer NOT NULL DEFAULT 1;
