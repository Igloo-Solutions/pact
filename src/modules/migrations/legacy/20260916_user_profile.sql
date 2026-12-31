-- Legacy schema migration 20260916_user_profile. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name varchar; ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar varchar;
