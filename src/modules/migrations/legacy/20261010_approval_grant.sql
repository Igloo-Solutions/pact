-- Explicit delegation only. Existing credentials receive no approval permission.
ALTER TYPE public.enum_api_keys_scopes ADD VALUE IF NOT EXISTS 'wiki:approve';
