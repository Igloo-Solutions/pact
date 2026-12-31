-- Preserve explicit requests received while a worker holds the repository lease.
ALTER TABLE pact.repositories ADD COLUMN sync_request_version bigint NOT NULL DEFAULT 0;
ALTER TABLE pact.repositories ADD COLUMN sync_checked_at timestamptz;
UPDATE pact.repositories SET sync_checked_at=synced_at;
