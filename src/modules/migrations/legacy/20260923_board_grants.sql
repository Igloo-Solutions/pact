-- Legacy schema migration 20260923_board_grants. Applied history is recorded in public.payload_migrations.
-- A key may be granted every board, including boards created after it, and administrator-sponsored keys may
-- carry boards:manage to create and configure boards. The enum value is added here, in its own transaction,
-- so the platform migration that grants it can use it.
ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'boards:manage';
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS all_boards boolean NOT NULL DEFAULT false;
