CREATE TABLE IF NOT EXISTS pact.agents (
 id uuid PRIMARY KEY, handle text NOT NULL UNIQUE, name text NOT NULL,
 description text NOT NULL DEFAULT '', sponsor_user_id text NOT NULL,
 webhook_url text, webhook_secret text, disabled boolean NOT NULL DEFAULT false,
 version integer NOT NULL DEFAULT 1 CHECK(version > 0), created_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pact.events ADD COLUMN IF NOT EXISTS seq bigint GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX IF NOT EXISTS pact_events_seq ON pact.events(seq);
CREATE INDEX IF NOT EXISTS pact_events_board_seq ON pact.events(board_id,seq);
CREATE INDEX IF NOT EXISTS pact_events_task_seq ON pact.events(task_id,seq);
ALTER TABLE pact.comments ADD COLUMN IF NOT EXISTS mentions jsonb NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS pact_notifications_recipient ON pact.notifications(user_id,read_at,created_at DESC);
CREATE TABLE IF NOT EXISTS pact.webhook_deliveries (
 id uuid PRIMARY KEY, agent_id uuid NOT NULL REFERENCES pact.agents(id), event_id uuid NOT NULL REFERENCES pact.events(id),
 payload jsonb NOT NULL, state text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
 available_at timestamptz NOT NULL DEFAULT now(), last_error text, delivered_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(agent_id,event_id)
);
CREATE INDEX IF NOT EXISTS pact_webhook_pending ON pact.webhook_deliveries(state,available_at);
