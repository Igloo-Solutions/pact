-- A decision shows what the wording would become; it did not say why. The person who raises it is the one
-- who knows, so context.propose and context.update now require a rationale, and a revision may replace it.
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS rationale text;

-- Decisions raised before the field existed get the reason their own data records: an uploaded update was
-- raised because a newer version of the material arrived; a conflict was raised because two statements
-- disagree, and the contested points it quotes are its reason; anything else can only say what it asked
-- for. Each string names its origin so a reader knows it was reconstructed, not written by the proposer.
UPDATE pact.proposals SET rationale = CASE
    WHEN provenance IS NOT NULL THEN
        'A newer version of this material arrived from ' || (provenance->>'originPath') || '. The question is whether its wording replaces the current version'
        || COALESCE(' (' || (provenance->'diff'->>'linesAdded') || ' lines added, ' || (provenance->'diff'->>'linesRemoved') || ' removed)', '')
        || '. Reconstructed from the upload record; the sender gave no reason at the time.'
    WHEN kind = 'conflict' AND position('## Unresolved decisions' in body) > 0 THEN
        'The cited material contradicts what the document says, and nobody has ruled. The contested points, as the proposal records them:' || E'\n\n'
        || left(substring(body from position('## Unresolved decisions' in body) + length('## Unresolved decisions')), 3000)
        || CASE WHEN length(substring(body from position('## Unresolved decisions' in body))) - length('## Unresolved decisions') > 3000 THEN E'\n\n[The full list is in the proposed text.]' ELSE '' END
    WHEN kind = 'conflict' THEN
        'The cited material and the current wording disagree, and no resolution has been agreed. Both positions are in the proposed text. Reconstructed; the proposer gave no reason at the time.'
    ELSE
        'Raised before decisions carried a stated reason. What it asked for: ' || next_action || '.'
END
WHERE rationale IS NULL;
