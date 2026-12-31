-- Retain the credential and agent that recorded a sponsor's decision, including
-- after revocation, rotation or deletion. Earlier human votes remain unattributed
-- to credentials; no approvals or authority are backfilled.
ALTER TABLE pact.votes ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE pact.votes ADD COLUMN IF NOT EXISTS agent_id uuid;
