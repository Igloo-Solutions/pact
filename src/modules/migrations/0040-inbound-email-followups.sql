-- Email intake follow-ups. A message PACT verified but refused at the endpoint (larger than this
-- installation accepts) is kept as a row without its body, so an administrator sees it and is alerted.
ALTER TABLE pact.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_state_check;
ALTER TABLE pact.inbound_emails ADD CONSTRAINT inbound_emails_state_check
    CHECK(state IN ('received','processed','ignored','unrouted','failed','dismissed','refused'));

-- When administrators were told a message needs attention. Alerts are batched, so the settings row
-- keeps when the last one went out.
ALTER TABLE pact.inbound_emails ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
ALTER TABLE pact.inbound_email_settings ADD COLUMN IF NOT EXISTS last_alert_at timestamptz;
CREATE INDEX IF NOT EXISTS inbound_emails_unalerted ON pact.inbound_emails(received_at, id)
    WHERE alerted_at IS NULL AND state IN ('unrouted','failed','refused','ignored');

-- A reply to a closed task becomes a new task that points back to the one it answers.
ALTER TABLE pact.inbound_emails ADD COLUMN IF NOT EXISTS follow_up_of uuid;
CREATE INDEX IF NOT EXISTS inbound_emails_follow_up ON pact.inbound_emails(follow_up_of, processed_at DESC) WHERE follow_up_of IS NOT NULL;

-- A message row outlives the task, comment or board it produced. Removing one of them clears the link
-- instead of being refused; the row still recognises a repeat by its message key.
ALTER TABLE pact.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_board_id_fkey;
ALTER TABLE pact.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_task_id_fkey;
ALTER TABLE pact.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_comment_id_fkey;
ALTER TABLE pact.inbound_emails ADD CONSTRAINT inbound_emails_board_id_fkey FOREIGN KEY(board_id) REFERENCES pact.boards(id) ON DELETE SET NULL;
ALTER TABLE pact.inbound_emails ADD CONSTRAINT inbound_emails_task_id_fkey FOREIGN KEY(task_id) REFERENCES pact.tasks(id) ON DELETE SET NULL;
ALTER TABLE pact.inbound_emails ADD CONSTRAINT inbound_emails_comment_id_fkey FOREIGN KEY(comment_id) REFERENCES pact.comments(id) ON DELETE SET NULL;
ALTER TABLE pact.inbound_emails ADD CONSTRAINT inbound_emails_follow_up_of_fkey FOREIGN KEY(follow_up_of) REFERENCES pact.tasks(id) ON DELETE SET NULL;

-- Administrators' alerts about mail that needs attention are their own in-app category.
ALTER TABLE pact.notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE pact.notifications ADD CONSTRAINT notifications_category_check
    CHECK (category IN ('assigned','mentioned','comments','updates','decisions','digest','releases','intake'));
ALTER TABLE pact.in_app_preferences ADD COLUMN IF NOT EXISTS intake boolean NOT NULL DEFAULT true;

-- The intake now acts as itself rather than with the saving administrator's account, so owner_user_id
-- only records who saved. Messages that failed because that member lost access are retried.
COMMENT ON COLUMN pact.inbound_email_settings.owner_user_id IS 'The administrator who last saved these settings. Not used for authority.';
UPDATE pact.inbound_emails SET attempts=0,available_at=now(),updated_at=now() WHERE state='failed' AND reason='owner_unavailable' AND raw IS NOT NULL;
