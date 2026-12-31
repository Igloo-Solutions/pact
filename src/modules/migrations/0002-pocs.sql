CREATE TABLE pact.pocs (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id),
 title text NOT NULL, description text NOT NULL DEFAULT '', current_revision integer NOT NULL DEFAULT 0,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pocs_board ON pact.pocs(board_id,updated_at DESC,id);
CREATE TABLE pact.poc_versions (
 poc_id uuid NOT NULL REFERENCES pact.pocs(id), revision integer NOT NULL,
 base_revision integer NOT NULL, manifest jsonb NOT NULL, manifest_hash text NOT NULL,
 entrypoint text, summary text NOT NULL, actor text NOT NULL, total_bytes bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(poc_id,revision)
);
