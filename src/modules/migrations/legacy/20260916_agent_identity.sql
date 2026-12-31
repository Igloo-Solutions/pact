-- Legacy schema migration 20260916_agent_identity. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS agent_id varchar; CREATE INDEX IF NOT EXISTS api_keys_agent_id_idx ON api_keys(agent_id); ALTER TABLE users ADD COLUMN IF NOT EXISTS handle varchar; CREATE UNIQUE INDEX IF NOT EXISTS users_handle_idx ON users(handle);
