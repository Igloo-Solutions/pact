-- A decision gains a key people can say out loud, and the link between a task and the decision it waits on
-- becomes a row instead of a string buried in the task's JSON.
--
-- Until now a task pointed at a decision through externalLinks {"externalId":"change:<uuid>"}. That reads only
-- one way: a decision could scan the JSON for tasks, but no task query could answer "what is this blocked by",
-- nothing kept the pointer honest when a proposal went away, and a raw UUID cannot be shown in a table cell.
--
-- decision_number is backfilled in creation order rather than left to the identity default, which would number
-- the existing rows in whatever physical order the table happens to hold them. The sequence then continues from
-- the highest number in use, so keys stay stable and never repeat.
-- Numbering and the switch to an identity column run together, and only while the column is still plain:
-- a GENERATED ALWAYS column refuses an UPDATE naming it, so the two cannot be separated and re-run.
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS decision_number bigint;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'pact.proposals'::regclass
                   AND attname = 'decision_number' AND attidentity <> '') THEN
        UPDATE pact.proposals p SET decision_number = ordered.n
        FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM pact.proposals) ordered
        WHERE p.id = ordered.id AND p.decision_number IS NULL;
        ALTER TABLE pact.proposals ALTER COLUMN decision_number SET NOT NULL;
        ALTER TABLE pact.proposals ALTER COLUMN decision_number ADD GENERATED ALWAYS AS IDENTITY;
        PERFORM setval(pg_get_serial_sequence('pact.proposals', 'decision_number'),
                       COALESCE((SELECT MAX(decision_number) FROM pact.proposals), 0) + 1, false);
    END IF;
END $$;
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS decision_key text
    GENERATED ALWAYS AS ('DECI-' || decision_number::text) STORED;
CREATE UNIQUE INDEX IF NOT EXISTS proposals_key_unique ON pact.proposals(decision_key);

-- One row per (task, decision). blocking separates "this task waits on that ruling" from "that ruling is worth
-- reading here": a task can be linked to a decision and still be workable, which is the common case when only
-- part of the task turns on the wording. Both foreign keys cascade, so a link never outlives what it joins.
CREATE TABLE IF NOT EXISTS pact.task_decisions (
    task_id uuid NOT NULL REFERENCES pact.tasks(id) ON DELETE CASCADE,
    proposal_id uuid NOT NULL REFERENCES pact.proposals(id) ON DELETE CASCADE,
    blocking boolean NOT NULL DEFAULT true,
    created_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, proposal_id)
);
CREATE INDEX IF NOT EXISTS task_decisions_proposal ON pact.task_decisions(proposal_id);

-- Every existing change: pointer becomes a row. The externalLinks entries stay exactly as they are: instances
-- and agents still read them, and the application keeps writing them alongside the rows.
INSERT INTO pact.task_decisions(task_id, proposal_id, blocking, created_by)
SELECT t.id, p.id, true, 'migration:0015'
FROM pact.tasks t
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.data->'externalLinks', '[]'::jsonb)) AS link(entry)
JOIN pact.proposals p ON p.id::text = substring(link.entry->>'externalId' FROM 8)
WHERE link.entry->>'externalId' LIKE 'change:%'
ON CONFLICT (task_id, proposal_id) DO NOTHING;
