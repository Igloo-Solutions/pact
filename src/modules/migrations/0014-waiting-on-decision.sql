-- Work that cannot move until the wiki says something is a state of its own, not a Blocked with a comment.
-- Every board gains a Waiting on decision status (category blocked) unless it already has one, and its schema
-- version moves so that connected agents reread the definition before their next write.
UPDATE pact.boards SET
    definition = jsonb_set(definition, '{statuses}', (definition->'statuses') || '[{"id":"waiting-on-decision","label":"Waiting on decision","category":"blocked"}]'::jsonb),
    schema_version = schema_version + 1
WHERE NOT (definition->'statuses') @> '[{"id":"waiting-on-decision"}]'::jsonb;
