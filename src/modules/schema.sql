CREATE SCHEMA IF NOT EXISTS pact;
CREATE TABLE IF NOT EXISTS pact.rate_limits (actor text NOT NULL, window_id bigint NOT NULL, count integer NOT NULL, PRIMARY KEY(actor,window_id));
CREATE TABLE IF NOT EXISTS pact.boards (
 id uuid PRIMARY KEY, key text NOT NULL UNIQUE, name text NOT NULL,
 timezone text NOT NULL, schema_version integer NOT NULL DEFAULT 1 CHECK(schema_version > 0),
 definition jsonb NOT NULL, archived boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS pact.tasks (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id),
 task_number bigint GENERATED ALWAYS AS IDENTITY,
 task_key text GENERATED ALWAYS AS ('PACT-' || task_number::text) STORED UNIQUE,
 version integer NOT NULL DEFAULT 1 CHECK(version > 0), data jsonb NOT NULL,
 title text GENERATED ALWAYS AS (data->>'title') STORED,
 status_id text GENERATED ALWAYS AS (data->>'statusId') STORED,
 assignee_id text GENERATED ALWAYS AS (data->>'assigneeId') STORED,
 due_date text GENERATED ALWAYS AS (data->>'dueDate') STORED,
 archived boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 legacy_source text, legacy_id text, UNIQUE(legacy_source,legacy_id)
);
ALTER TABLE pact.tasks ADD COLUMN IF NOT EXISTS task_number bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE pact.tasks ADD COLUMN IF NOT EXISTS task_key text GENERATED ALWAYS AS ('PACT-' || task_number::text) STORED;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_key_unique ON pact.tasks(task_key);
CREATE INDEX IF NOT EXISTS tasks_board_status ON pact.tasks(board_id,archived,status_id,id);
CREATE INDEX IF NOT EXISTS tasks_board_assignee ON pact.tasks(board_id,archived,assignee_id,id);
CREATE INDEX IF NOT EXISTS tasks_board_due ON pact.tasks(board_id,archived,due_date,id);
CREATE INDEX IF NOT EXISTS tasks_text ON pact.tasks USING gin(to_tsvector('simple',title));
CREATE TABLE IF NOT EXISTS pact.events (
 id uuid PRIMARY KEY, board_id uuid REFERENCES pact.boards(id), task_id uuid REFERENCES pact.tasks(id),
 actor text NOT NULL, operation text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.outbox (
 id uuid PRIMARY KEY REFERENCES pact.events(id), payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(), last_error text
);
CREATE TABLE IF NOT EXISTS pact.receipts (
 actor text NOT NULL, operation text NOT NULL, key text NOT NULL, request_hash text NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor,operation,key)
);
CREATE TABLE IF NOT EXISTS pact.comments (
 id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES pact.tasks(id), actor text NOT NULL,
 body text NOT NULL, version integer NOT NULL DEFAULT 1, deleted boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.views (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id), name text NOT NULL,
 version integer NOT NULL DEFAULT 1, definition jsonb NOT NULL, actor text NOT NULL
);
CREATE TABLE IF NOT EXISTS pact.subscriptions (
 task_id uuid NOT NULL REFERENCES pact.tasks(id), user_id text NOT NULL, PRIMARY KEY(task_id,user_id)
);
CREATE TABLE IF NOT EXISTS pact.notifications (
 id uuid PRIMARY KEY, event_id uuid NOT NULL, user_id text NOT NULL, task_id uuid REFERENCES pact.tasks(id),
 data jsonb NOT NULL, read_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(event_id,user_id)
);
CREATE TABLE IF NOT EXISTS pact.digests (
 board_id uuid NOT NULL REFERENCES pact.boards(id), user_id text NOT NULL, local_date date NOT NULL,
 notification_id uuid NOT NULL, PRIMARY KEY(board_id,user_id,local_date)
);
CREATE TABLE IF NOT EXISTS pact.sources (
 id uuid NOT NULL, revision integer NOT NULL, title text NOT NULL, body text NOT NULL,
 provenance jsonb NOT NULL, content_hash text NOT NULL, actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(id,revision)
);
CREATE TABLE IF NOT EXISTS pact.records (
 id uuid PRIMARY KEY, slug text NOT NULL UNIQUE, title text NOT NULL, revision integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pact.record_revisions (
 record_id uuid NOT NULL REFERENCES pact.records(id), revision integer NOT NULL,
 body text NOT NULL, sources jsonb NOT NULL, classification text NOT NULL CHECK(classification IN ('approved','legacy')),
 receipt_id uuid, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(record_id,revision)
);
CREATE TABLE IF NOT EXISTS pact.proposals (
 id uuid PRIMARY KEY, record_id uuid NOT NULL REFERENCES pact.records(id), base_revision integer NOT NULL,
 revision integer NOT NULL DEFAULT 1, policy_revision integer NOT NULL DEFAULT 1,
 kind text NOT NULL CHECK(kind IN ('ordinary','conflict')), state text NOT NULL DEFAULT 'open',
 body text NOT NULL, sources jsonb NOT NULL, approvers jsonb NOT NULL,
 owner text NOT NULL, next_action text NOT NULL, review_on text, reason text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.votes (
 id uuid PRIMARY KEY, proposal_id uuid NOT NULL REFERENCES pact.proposals(id), revision integer NOT NULL,
 policy_revision integer NOT NULL, base_revision integer NOT NULL, user_id text NOT NULL,
 decision text NOT NULL CHECK(decision IN ('approve','object')), reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.applications (
 id uuid PRIMARY KEY, proposal_id uuid NOT NULL UNIQUE REFERENCES pact.proposals(id),
 record_id uuid NOT NULL REFERENCES pact.records(id), revision integer NOT NULL, evidence jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.context_activity (
 id uuid PRIMARY KEY, proposal_id uuid REFERENCES pact.proposals(id), actor text NOT NULL,
 operation text NOT NULL, data jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pact.pending_actions (
 id uuid PRIMARY KEY, application_id uuid NOT NULL REFERENCES pact.applications(id),
 board_id uuid NOT NULL REFERENCES pact.boards(id), task_id uuid NOT NULL REFERENCES pact.tasks(id),
 input jsonb NOT NULL, actor text NOT NULL, state text NOT NULL DEFAULT 'pending', result jsonb
);
CREATE TABLE IF NOT EXISTS pact.schedules (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id), version integer NOT NULL DEFAULT 1,
 definition jsonb NOT NULL, template jsonb NOT NULL, paused boolean NOT NULL DEFAULT true,
 last_instant timestamptz, generated integer NOT NULL DEFAULT 0, error text
);
CREATE TABLE IF NOT EXISTS pact.occurrences (
 schedule_id uuid NOT NULL REFERENCES pact.schedules(id), instant timestamptz NOT NULL,
 schedule_version integer NOT NULL, task_id uuid NOT NULL REFERENCES pact.tasks(id), skipped jsonb,
 PRIMARY KEY(schedule_id,instant)
);
CREATE TABLE IF NOT EXISTS pact.integrations (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id), repository_id text NOT NULL UNIQUE,
 installation_id text NOT NULL, enabled boolean NOT NULL DEFAULT false, definition jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS pact.deliveries (
 id text PRIMARY KEY, integration_id uuid REFERENCES pact.integrations(id), payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending', result jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
