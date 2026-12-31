-- Legacy schema migration 20260918_decide_grant. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TYPE enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'wiki:decide';
