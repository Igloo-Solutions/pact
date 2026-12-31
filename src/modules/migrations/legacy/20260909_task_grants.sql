-- Legacy schema migration 20260909_task_grants. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'tasks:read'; ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'tasks:write'; ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS board_ids jsonb DEFAULT '[]'::jsonb;
