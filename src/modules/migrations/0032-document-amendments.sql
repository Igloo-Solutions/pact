-- Published bodies and historical evidence stay unchanged. Earlier pending decisions
-- must be revised into checked line edits before they can amend a published master.
ALTER TABLE pact.proposals ADD COLUMN document_changes jsonb;
ALTER TABLE pact.proposals ADD COLUMN document_justification jsonb NOT NULL DEFAULT '{}';
