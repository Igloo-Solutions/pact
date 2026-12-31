-- Legacy schema migration 20261030_email_grant. Applied history is recorded in public.payload_migrations.
-- Administrator-sponsored keys may carry email:manage to configure email intake and handle its queue. The enum
-- value is added here, in its own transaction, so the platform migration that grants it can use it.
ALTER TYPE public.enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'email:manage';
