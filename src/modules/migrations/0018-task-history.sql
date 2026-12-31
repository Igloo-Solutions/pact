CREATE INDEX IF NOT EXISTS pact_comments_history ON pact.comments(task_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS pact_events_history ON pact.events(task_id,created_at DESC,id DESC);
