-- Legacy schema migration 20260909_private_access. Applied history is recorded in public.payload_migrations.
-- Preserved verbatim from the previous migration source; never edit an applied migration.
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled boolean DEFAULT false;
