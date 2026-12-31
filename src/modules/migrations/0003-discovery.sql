CREATE EXTENSION IF NOT EXISTS pg_trgm;
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS applicability jsonb NOT NULL DEFAULT '{"scope":null,"components":[]}';
ALTER TABLE pact.record_revisions ADD COLUMN IF NOT EXISTS applicability jsonb NOT NULL DEFAULT '{"scope":null,"components":[]}';
CREATE INDEX IF NOT EXISTS pact_record_text ON pact.record_revisions USING gin(to_tsvector('simple',body));
CREATE INDEX IF NOT EXISTS pact_source_text ON pact.sources USING gin(to_tsvector('simple',body));
CREATE INDEX IF NOT EXISTS pact_record_title ON pact.records USING gin(title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS pact_source_title ON pact.sources USING gin(title gin_trgm_ops);
CREATE TABLE IF NOT EXISTS pact.discovery_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), version integer NOT NULL DEFAULT 1,
 component_links jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO pact.discovery_settings(id) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS pact.code_snapshots (
 id uuid PRIMARY KEY, board_id uuid NOT NULL REFERENCES pact.boards(id), repository text NOT NULL,
 commit_hash text NOT NULL, tool_version text NOT NULL, content_hash text NOT NULL,
 graph jsonb NOT NULL, record_refs jsonb NOT NULL DEFAULT '[]', coverage jsonb NOT NULL,
 actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(board_id,repository,commit_hash,content_hash)
);
CREATE INDEX IF NOT EXISTS pact_code_board ON pact.code_snapshots(board_id,created_at DESC,id);
