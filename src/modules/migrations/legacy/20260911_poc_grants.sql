-- Legacy schema migration 20260911_poc_grants. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'pocs:read'; ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'pocs:write';
