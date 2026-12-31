-- An outbox entry whose own retry bookkeeping cannot be written (a fault in the row itself) is set aside here, so the
-- worker skips it until the time given instead of selecting it first on every pass and starving the entries behind it.
CREATE TABLE IF NOT EXISTS pact.outbox_deferred (
 id uuid PRIMARY KEY,
 until timestamptz NOT NULL,
 reason text NOT NULL DEFAULT '',
 attempts integer NOT NULL DEFAULT 1,
 deferred_at timestamptz NOT NULL DEFAULT now()
);

-- Tasks the earlier decision forms created carried the decision in ordinary task text: "Decide: <document title>" or
-- "Prepare decision review: <title>", with the decision's address, rationale and next action in the description. Board
-- readers without documentation access could read, search and match on that text. This upgrade rewrites them to the
-- generic wording the forms write now; from then on every reader sees a task's text as stored. History written before
-- the upgrade keeps the original text and is shown to readers without documentation access in the generic wording.
-- When the upgrade ran. History written up to then is the history that can carry the old forms' text. A second run
-- (npm run rewrite:decision-forms) keeps the first time.
CREATE TABLE IF NOT EXISTS pact.decision_form_upgrade (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO pact.decision_form_upgrade(id) VALUES(true) ON CONFLICT (id) DO NOTHING;
-- Each task rewritten here, with the title its form generated and the decision it linked: history of that task written
-- no later than recorded_at is shown with the generic title, and any of its text naming that decision with the generic
-- description. Ordinary titles that merely start the same way are not recorded and are shown as written.
CREATE TABLE IF NOT EXISTS pact.legacy_decision_titles (
 task_id uuid PRIMARY KEY,
 title text NOT NULL,
 generic text NOT NULL,
 -- The ID of the decision the form linked in the description, and the generic description shown instead: any text
 -- linking that decision, however it was later edited or formatted, is shown with the generic description.
 address text,
 generic_description text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS legacy_decision_titles_title ON pact.legacy_decision_titles(title);
CREATE INDEX IF NOT EXISTS legacy_decision_titles_address ON pact.legacy_decision_titles(address);
INSERT INTO pact.legacy_decision_titles(task_id,title,generic,address,generic_description)
SELECT DISTINCT ON (e.task_id) e.task_id, e.data->'after'->>'title',
    CASE WHEN e.data->'after'->>'title' LIKE 'Decide: %' THEN 'Get the linked decision agreed' ELSE 'Prepare decision review' END,
    lower(substring(e.data->'after'->>'description' from '/decisions\?id=([0-9a-fA-F-]+)')),
    CASE WHEN e.data->'after'->>'title' LIKE 'Decide: %' THEN 'A change to the wiki is waiting for its deciders. The decision is linked to this task; people who can read documents open it from the task.'
        ELSE 'Prepare a review brief for the decision linked to this task. You need wiki:read and the documentation section to read it.' END
FROM pact.events e
WHERE e.operation='tasks.create' AND e.task_id IS NOT NULL
  AND ((e.data->'after'->>'title' LIKE 'Decide: %' AND e.data->'after'->>'description' LIKE 'A change to the wiki is waiting for a decision.%')
    OR ((e.data->'after'->>'title' LIKE 'Prepare decision review: %' OR e.data->'after'->>'title' LIKE 'Prepare document review: %')
        AND e.data->'after'->>'description' LIKE 'Prepare a review brief for %'))
ORDER BY e.task_id, e.created_at
ON CONFLICT (task_id) DO NOTHING;
-- A task whose current title and description together are still what a form writes, found by its text rather than its
-- create event (it took that shape in a later edit). The same pair is stored in the generic wording on every save now.
INSERT INTO pact.legacy_decision_titles(task_id,title,generic,address,generic_description)
SELECT t.id, t.data->>'title',
    CASE WHEN t.data->>'title' ~ '^Decide: ' THEN 'Get the linked decision agreed' ELSE 'Prepare decision review' END,
    lower(substring(t.data->>'description' from '/decisions\?id=([0-9a-fA-F-]+)')),
    CASE WHEN t.data->>'title' ~ '^Decide: ' THEN 'A change to the wiki is waiting for its deciders. The decision is linked to this task; people who can read documents open it from the task.'
        ELSE 'Prepare a review brief for the decision linked to this task. You need wiki:read and the documentation section to read it.' END
FROM pact.tasks t
WHERE ((t.data->>'title' ~ '^Decide: ' AND t.data->>'description' ~ 'A change to the wiki is waiting for a decision\.|Open it: \S*/decisions\?id=')
   OR (t.data->>'title' ~ '^Prepare (decision|document) review: ' AND t.data->>'description' ~ '^Prepare a review brief for (?!the decision linked to this task)|\nDecision: \S*/decisions\?id=')) AND t.data->>'description' ~ '/decisions\?id=|"proposalId"'
ON CONFLICT (task_id) DO NOTHING;

-- Live writers lock their board row, then the task row, then the board's event lock, so events commit in sequence order
-- per board. The rewrite takes the same locks in the same order, each set by id: board rows, recorded task rows, event
-- locks.
SELECT 1 FROM (SELECT id FROM pact.boards ORDER BY id FOR UPDATE) boards;
SELECT 1 FROM (SELECT id FROM pact.tasks WHERE id IN (SELECT task_id FROM pact.legacy_decision_titles) ORDER BY id FOR UPDATE) locked;
SELECT pg_advisory_xact_lock(hashtextextended('pact.events:'||id::text,0)) FROM (SELECT id FROM pact.boards ORDER BY id) b;

WITH created AS (
    SELECT DISTINCT ON (e.task_id) e.task_id, e.data->'after'->>'title' AS title, e.data->'after'->>'description' AS description,
        CASE WHEN e.data->'after'->>'title' LIKE 'Decide: %' THEN 'track' ELSE 'prepare' END AS form
    FROM pact.events e
    WHERE e.operation='tasks.create' AND e.task_id IS NOT NULL
      AND ((e.data->'after'->>'title' LIKE 'Decide: %' AND e.data->'after'->>'description' LIKE 'A change to the wiki is waiting for a decision.%')
        OR ((e.data->'after'->>'title' LIKE 'Prepare decision review: %' OR e.data->'after'->>'title' LIKE 'Prepare document review: %')
            AND e.data->'after'->>'description' LIKE 'Prepare a review brief for %'))
    ORDER BY e.task_id, e.created_at
), cleaned AS (
    SELECT t.id, t.board_id, t.data AS before, c.form,
        -- The generated title is replaced wherever it sits in the current title; words a person added around it stay.
        CASE WHEN strpos(t.data->>'title',c.title)>0 THEN replace(t.data->>'title',c.title,CASE c.form WHEN 'track' THEN 'Get the linked decision agreed' ELSE 'Prepare decision review' END) END AS title,
        CASE WHEN c.form='track' THEN 'A change to the wiki is waiting for its deciders. The decision is linked to this task; people who can read documents open it from the task.'
            ELSE 'Prepare a review brief for the decision linked to this task. You need wiki:read and the documentation section to read it.' END AS generic,
        t.data->>'description' AS current, c.description AS generated,
        lower(substring(c.description from '/decisions\?id=([0-9a-fA-F-]+)')) AS address
    FROM pact.tasks t JOIN created c ON c.task_id=t.id
), described AS (
    SELECT id, board_id, before, title,
        CASE
            -- The generated block, wherever it sits, becomes the generic wording; text around it stays, unless that text
            -- names the decision too, when the case below applies at once (so a second run finds nothing left to change).
            WHEN strpos(current,generated)>0 AND NOT (address IS NOT NULL AND strpos(lower(replace(current,generated,generic)),address)>0) THEN replace(current,generated,generic)
            -- A description that was edited inside the generated block but still names the decision is replaced, since
            -- what is the person's and what is the form's can no longer be told apart. It is kept in the task's history.
            -- Any mention of the decision's ID (its address, or the old preparation instructions naming the proposal) counts.
            WHEN address IS NOT NULL AND strpos(lower(current),address)>0 THEN generic||E'\n\nThe earlier description named the decision and was replaced; it is kept in this task''s history.'
        END AS description
    FROM cleaned
), changed AS (
    UPDATE pact.tasks t SET data=t.data
            || CASE WHEN x.title IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title',x.title) END
            || CASE WHEN x.description IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('description',x.description) END,
        version=version+1, updated_at=now()
    FROM described x WHERE x.id=t.id AND (x.title IS NOT NULL OR x.description IS NOT NULL)
    RETURNING t.id, t.board_id, x.before, t.data, t.archived, t.version
)
-- Each rewrite is recorded in the task's history as an upgrade, with the text before and after, so people who can read
-- documents see what changed and why.
, logged AS (
    INSERT INTO pact.events(id,board_id,task_id,actor,operation,data)
    SELECT gen_random_uuid(), board_id, id, 'service:upgrade', 'tasks.update',
        jsonb_build_object('before',before,'after',data,'archived',archived,'version',version,
            'reason','Upgrade 0043 replaced text an earlier decision form wrote with the generic wording, so board readers without documentation access do not see the decision.')
    FROM changed RETURNING id, board_id, task_id
)
-- Every event has its outbox entry; these are written already delivered, so nobody is notified of the rewrite.
INSERT INTO pact.outbox(id,payload,state)
SELECT id, jsonb_build_object('boardId',board_id,'taskId',task_id,'operation','tasks.update'), 'done' FROM logged;

-- Tasks recorded by their current shape: both fields become the generic wording, since what the form wrote and what a
-- person changed can no longer be told apart. The earlier text stays in the task's history.
WITH shaped AS (
    SELECT t.id, t.board_id, t.data AS before, l.generic, l.generic_description
    FROM pact.tasks t JOIN pact.legacy_decision_titles l ON l.task_id=t.id
    WHERE ((t.data->>'title' ~ '^Decide: ' AND t.data->>'description' ~ 'A change to the wiki is waiting for a decision\.|Open it: \S*/decisions\?id=')
       OR (t.data->>'title' ~ '^Prepare (decision|document) review: ' AND t.data->>'description' ~ '^Prepare a review brief for (?!the decision linked to this task)|\nDecision: \S*/decisions\?id=')) AND t.data->>'description' ~ '/decisions\?id=|"proposalId"'
), changed AS (
    UPDATE pact.tasks t SET data=t.data||jsonb_build_object('title',x.generic,'description',x.generic_description||E'\n\nThe earlier description named the decision and was replaced; it is kept in this task''s history.'),
        version=version+1, updated_at=now()
    FROM shaped x WHERE x.id=t.id
    RETURNING t.id, t.board_id, x.before, t.data, t.archived, t.version
)
, logged AS (
    INSERT INTO pact.events(id,board_id,task_id,actor,operation,data)
    SELECT gen_random_uuid(), board_id, id, 'service:upgrade', 'tasks.update',
        jsonb_build_object('before',before,'after',data,'archived',archived,'version',version,
            'reason','Upgrade 0043 replaced text an earlier decision form wrote with the generic wording, so board readers without documentation access do not see the decision.')
    FROM changed RETURNING id, board_id, task_id
)
-- Every event has its outbox entry; these are written already delivered, so nobody is notified of the rewrite.
INSERT INTO pact.outbox(id,payload,state)
SELECT id, jsonb_build_object('boardId',board_id,'taskId',task_id,'operation','tasks.update'), 'done' FROM logged;
