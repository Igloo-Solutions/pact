-- Where a catch-up of recently updated pull requests continues. Each synchronization reads a bounded number of pages, so
-- a repository with more updates than one pass covers finishes over several passes instead of starting again every time.
-- recent_page is the next page to read; recent_from is when the running catch-up began, which is as far as it can vouch for.
ALTER TABLE pact.repositories ADD COLUMN IF NOT EXISTS recent_page integer NOT NULL DEFAULT 1;
ALTER TABLE pact.repositories ADD COLUMN IF NOT EXISTS recent_from timestamptz;
