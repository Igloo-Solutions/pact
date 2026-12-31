-- Inbound email intake. A message handed to PACT by a mailbox-side forwarder becomes one task, or a
-- comment on the task its thread already has. Nothing here names a mailbox, a provider or a board:
-- which address goes to which board is this instance's configuration.

-- One row of configuration per instance, edited with an expected version like other instance settings.
-- The transport secret is never stored here; it stays in the operator's private environment.
CREATE TABLE IF NOT EXISTS pact.inbound_email_settings (
    id boolean PRIMARY KEY DEFAULT true CHECK(id),
    enabled boolean NOT NULL DEFAULT false,
    definition jsonb NOT NULL DEFAULT '{}',
    -- The member whose authority the intake acts with, the same way a recurring schedule names its owner.
    owner_user_id text,
    version integer NOT NULL DEFAULT 1 CHECK(version > 0),
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO pact.inbound_email_settings(id) VALUES(true) ON CONFLICT DO NOTHING;

-- Every message PACT was handed, whatever became of it. The unique message key is what makes a retried
-- or concurrent delivery of the same message a no-op: the RFC Message-ID, or the hash of the raw message
-- when it has none. The raw message is kept only while it may still be needed to create the task: it is
-- cleared once the message is processed or dismissed, and after a retention period when it was ignored.
CREATE TABLE IF NOT EXISTS pact.inbound_emails (
    id uuid PRIMARY KEY,
    message_key text NOT NULL UNIQUE,
    message_id text,
    transport text NOT NULL,
    state text NOT NULL DEFAULT 'received' CHECK(state IN ('received','processed','ignored','unrouted','failed','dismissed')),
    reason text,
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz NOT NULL DEFAULT now(),
    sender_address text,
    sender_name text,
    original_recipient text,
    recipient_source text,
    subject text,
    reference_keys jsonb NOT NULL DEFAULT '[]',
    sent_at timestamptz,
    raw bytea,
    raw_bytes integer NOT NULL CHECK(raw_bytes > 0),
    raw_sha256 text NOT NULL,
    board_id uuid REFERENCES pact.boards(id),
    task_id uuid REFERENCES pact.tasks(id),
    comment_id uuid REFERENCES pact.comments(id),
    outcome jsonb,
    duplicates integer NOT NULL DEFAULT 0,
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbound_emails_due ON pact.inbound_emails(state, available_at);
CREATE INDEX IF NOT EXISTS inbound_emails_task ON pact.inbound_emails(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inbound_emails_sender ON pact.inbound_emails(sender_address, received_at);
CREATE INDEX IF NOT EXISTS inbound_emails_received ON pact.inbound_emails(received_at DESC, id);
