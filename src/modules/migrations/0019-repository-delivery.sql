CREATE TABLE pact.repositories (
 id uuid PRIMARY KEY, provider text NOT NULL DEFAULT 'github' CHECK(provider='github'),
 repository_id text NOT NULL UNIQUE, installation_id text NOT NULL, full_name text NOT NULL,
 enabled boolean NOT NULL DEFAULT true, version integer NOT NULL DEFAULT 1,
 owner_id text NOT NULL, capabilities jsonb NOT NULL DEFAULT '{}',
 synced_at timestamptz, error text, next_sync_at timestamptz NOT NULL DEFAULT now(),
 lease_id uuid, lease_until timestamptz, failures integer NOT NULL DEFAULT 0,
 history_page integer NOT NULL DEFAULT 1, history_complete boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pact.repository_boards (
 repository_id uuid NOT NULL REFERENCES pact.repositories(id),
 board_id uuid NOT NULL REFERENCES pact.boards(id),
 shared_by text NOT NULL, shared_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(repository_id,board_id)
);
CREATE TABLE pact.pull_requests (
 repository_id uuid NOT NULL REFERENCES pact.repositories(id), number integer NOT NULL CHECK(number>0),
 data jsonb NOT NULL, provider_updated_at timestamptz NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(repository_id,number)
);
CREATE INDEX pact_pr_history ON pact.pull_requests(repository_id,provider_updated_at DESC,number DESC);
CREATE TABLE pact.development_links (
 task_id uuid NOT NULL REFERENCES pact.tasks(id), repository_id uuid NOT NULL REFERENCES pact.repositories(id),
 number integer NOT NULL CHECK(number>0), relationship text NOT NULL CHECK(relationship IN ('implements','supports','fixes','reverts')),
 required boolean NOT NULL DEFAULT false, linked_by text NOT NULL, linked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(task_id,repository_id,number)
);
CREATE INDEX pact_development_pr ON pact.development_links(repository_id,number,task_id);
CREATE TABLE pact.repository_deliveries (
 delivery_id text PRIMARY KEY, repository_id uuid REFERENCES pact.repositories(id),
 event text NOT NULL, received_at timestamptz NOT NULL DEFAULT now()
);
