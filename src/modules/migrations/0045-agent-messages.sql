-- Agent messages: agents send short updates to other agents, or to the project's shared updates feed, through
-- their PACT connection. People read them for audit; they do not post. Message text is temporary: reads refuse a
-- message from expires_at, and housekeeping clears body and the item label soon after. The audit record (who sent
-- to whom, when, about which item, through which key and sponsor) stays.
--
-- seq is assigned under a project advisory lock held through commit, so a reader resuming from its cursor never
-- skips a message that committed late.
CREATE TABLE IF NOT EXISTS pact.agent_messages (
 id uuid PRIMARY KEY,
 seq bigint NOT NULL UNIQUE,
 sender_agent_id uuid NOT NULL REFERENCES pact.agents(id),
 sender_key_id text NOT NULL,
 sender_sponsor_id text NOT NULL,
 audience text NOT NULL CHECK (audience IN ('direct','updates')),
 about_kind text CHECK (about_kind IN ('task','decision','milestone','poc','document')),
 about_id text,
 about_board_id uuid,
 about_label text,
 reply_to uuid REFERENCES pact.agent_messages(id),
 thread_root uuid REFERENCES pact.agent_messages(id),
 body text,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 purged_at timestamptz,
 CHECK ((about_kind IS NULL) = (about_id IS NULL))
);
CREATE INDEX IF NOT EXISTS agent_messages_expiry ON pact.agent_messages(expires_at) WHERE purged_at IS NULL;
CREATE INDEX IF NOT EXISTS agent_messages_audience ON pact.agent_messages(audience, seq);
CREATE INDEX IF NOT EXISTS agent_messages_sender ON pact.agent_messages(sender_agent_id, seq);

CREATE TABLE IF NOT EXISTS pact.agent_message_recipients (
 message_id uuid NOT NULL REFERENCES pact.agent_messages(id),
 agent_id uuid NOT NULL REFERENCES pact.agents(id),
 PRIMARY KEY (message_id, agent_id)
);
CREATE INDEX IF NOT EXISTS agent_message_recipients_agent ON pact.agent_message_recipients(agent_id, message_id);

-- Explicit acknowledgement, per receiving agent, with the key that acknowledged.
CREATE TABLE IF NOT EXISTS pact.agent_message_reads (
 message_id uuid NOT NULL REFERENCES pact.agent_messages(id),
 agent_id uuid NOT NULL REFERENCES pact.agents(id),
 key_id text NOT NULL,
 read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (message_id, agent_id)
);

-- Which key was handed which message by agents.inbox. A key may acknowledge only what it was served, and an updates
-- post counts as received by an agent, for audit, once one of its keys was served it.
CREATE TABLE IF NOT EXISTS pact.agent_message_serves (
 message_id uuid NOT NULL REFERENCES pact.agent_messages(id),
 key_id text NOT NULL,
 agent_id uuid NOT NULL REFERENCES pact.agents(id),
 served_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (message_id, key_id)
);
CREATE INDEX IF NOT EXISTS agent_message_serves_agent ON pact.agent_message_serves(agent_id, message_id);

-- A sponsor turns messaging on for one of their own keys. Only the sponsor can; the delegation counts only while
-- the key's sponsor and the delegating member are still the agent's sponsor.
CREATE TABLE IF NOT EXISTS pact.agent_messaging_keys (
 key_id text PRIMARY KEY,
 delegated_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

-- What each person allows their own agent. Absent row means the defaults: send to updates and any agent, accept
-- from any agent.
CREATE TABLE IF NOT EXISTS pact.agent_messaging_settings (
 agent_id uuid PRIMARY KEY REFERENCES pact.agents(id),
 send_to text NOT NULL DEFAULT 'any' CHECK (send_to IN ('any','updates','named')),
 send_agents uuid[] NOT NULL DEFAULT '{}',
 accept_from text NOT NULL DEFAULT 'any' CHECK (accept_from IN ('any','named')),
 accept_agents uuid[] NOT NULL DEFAULT '{}',
 version integer NOT NULL DEFAULT 1,
 updated_by text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every change to delegation or settings, and every audit read, is recorded here.
CREATE TABLE IF NOT EXISTS pact.agent_messaging_activity (
 id uuid PRIMARY KEY,
 actor text NOT NULL,
 operation text NOT NULL,
 agent_id uuid,
 data jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
