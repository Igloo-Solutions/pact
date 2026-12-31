-- An uploader or an administrator may remove a task or comment attachment. The row stays as a tombstone so
-- the task history, receipts and the content-addressed object keep their meaning; removed files are no longer
-- listed or served. Shared objects are reclaimed only by reference-aware storage cleanup.
ALTER TABLE pact.attachments ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE pact.attachments ADD COLUMN IF NOT EXISTS removed_by text;
ALTER TABLE pact.attachments ADD COLUMN IF NOT EXISTS removal_reason text;
