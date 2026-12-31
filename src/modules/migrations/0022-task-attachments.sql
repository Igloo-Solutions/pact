CREATE TABLE IF NOT EXISTS pact.attachments (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id), task_id uuid NOT NULL REFERENCES pact.tasks(id),
 comment_id uuid REFERENCES pact.comments(id), name text NOT NULL, content_type text NOT NULL,
 bytes integer NOT NULL CHECK(bytes > 0), sha256 text NOT NULL, actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pact_attachments_task ON pact.attachments(task_id, created_at, id);
