-- A scope vote an agent records for its sponsor keeps the credential and agent that recorded it, including after the
-- key is revoked, rotated or deleted. Earlier votes were all cast by people in a browser and stay unattributed to any
-- credential; no votes or grants are backfilled.
ALTER TABLE pact.milestone_votes ADD COLUMN IF NOT EXISTS key_id text;
ALTER TABLE pact.milestone_votes ADD COLUMN IF NOT EXISTS agent_id uuid;
-- Who a scope request was filed for: the member themselves, or the sponsor of the key or agent that filed it. It decides
-- who may withdraw the request as its filer and who hears what became of it. It is filled in only from evidence of the
-- filing itself: the member written into a browser or plain-key filer, or the sponsor recorded on the event that opened
-- the request. An agent identity alone does not say which sponsor's key filed it, so such a request is left with none;
-- only the milestone's owner or an administrator withdraws it, and its filer is not notified.
ALTER TABLE pact.milestone_requests ADD COLUMN IF NOT EXISTS requester_sponsor text;
UPDATE pact.milestone_requests r SET requester_sponsor=COALESCE(
    substring(r.requested_by FROM '^(?:user:|key:[^:]+:)(\d+)$'),
    (SELECT e.data->'delegated'->>'sponsorId' FROM pact.events e WHERE e.operation='milestone.request_opened' AND e.actor=r.requested_by
        AND e.data->'requestIds' ? r.id::text AND e.data->'delegated'->>'sponsorId' IS NOT NULL ORDER BY e.seq LIMIT 1))
WHERE r.requester_sponsor IS NULL;
