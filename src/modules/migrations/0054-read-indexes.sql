CREATE INDEX IF NOT EXISTS pact_pending_outbox ON pact.outbox (available_at,id) WHERE state='pending';
CREATE INDEX IF NOT EXISTS pact_votes_proposal ON pact.votes (proposal_id,created_at,id);
CREATE INDEX IF NOT EXISTS pact_activity_proposal ON pact.context_activity (proposal_id,created_at,id);
