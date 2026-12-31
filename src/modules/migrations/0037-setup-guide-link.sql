-- An instance may point members at its own written guide for connecting an agent.
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS setup_guide_url varchar;
