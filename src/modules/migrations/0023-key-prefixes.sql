-- Task and decision keys carry the project's name and the board's own prefix, so a key read on its own
-- says which instance and which board it came from: BOROTASK-30, BORODECI-1.
--
-- Both keys were STORED generated columns with the prefix written into the expression ('PACT-', 'DECI-'),
-- which is why every instance produced PACT-n whatever its board was called. They become ordinary columns
-- maintained by a trigger that reads the current prefixes, so an administrator can change a prefix and the
-- existing keys are rewritten in place. The numbers never move: only the text in front of them changes.

CREATE TABLE IF NOT EXISTS pact.instance_settings (
    id boolean PRIMARY KEY DEFAULT true CHECK(id),
    key_prefix text NOT NULL DEFAULT '' CHECK(key_prefix ~ '^[A-Z0-9]{0,12}$'),
    version integer NOT NULL DEFAULT 1 CHECK(version > 0)
);
INSERT INTO pact.instance_settings(id) VALUES(true) ON CONFLICT DO NOTHING;

-- A board's own segment. The board key stays what it is and keeps naming the board; this is the text that
-- goes into its task keys, which is usually a word about the work rather than about the project.
--
-- A board that already exists keeps the prefix its keys already carry, so applying this migration renames
-- nothing and every key written down anywhere still reads the same. Choosing a project or board prefix is
-- a deliberate administrator action, and the keys are rewritten then.
DO LANGUAGE plpgsql $migration$
DECLARE already boolean := EXISTS (SELECT 1 FROM pg_attribute
    WHERE attrelid='pact.boards'::regclass AND attname='task_prefix' AND NOT attisdropped);
BEGIN
    IF NOT already THEN
        ALTER TABLE pact.boards ADD COLUMN task_prefix text NOT NULL DEFAULT 'TASK';
        UPDATE pact.boards SET task_prefix='PACT';
        ALTER TABLE pact.boards ADD CONSTRAINT boards_task_prefix_check CHECK(task_prefix ~ '^[A-Z0-9]{1,12}$');
    END IF;
END
$migration$;

CREATE OR REPLACE FUNCTION pact.instance_prefix() RETURNS text LANGUAGE sql STABLE AS $fn$
    SELECT COALESCE((SELECT key_prefix FROM pact.instance_settings WHERE id), '');
$fn$;

-- Keys are rebuilt from their parts, so one function is the only place the shape is written down.
CREATE OR REPLACE FUNCTION pact.task_key(board uuid, number bigint) RETURNS text LANGUAGE sql STABLE AS $fn$
    SELECT pact.instance_prefix() || COALESCE((SELECT task_prefix FROM pact.boards WHERE id=board), 'TASK')
        || '-' || number::text;
$fn$;
CREATE OR REPLACE FUNCTION pact.decision_key(number bigint) RETURNS text LANGUAGE sql STABLE AS $fn$
    SELECT pact.instance_prefix() || 'DECI-' || number::text;
$fn$;

DO LANGUAGE plpgsql $migration$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='pact.tasks'::regclass AND attname='task_key' AND attgenerated<>'') THEN
        ALTER TABLE pact.tasks DROP COLUMN task_key;
        ALTER TABLE pact.tasks ADD COLUMN task_key text;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='pact.proposals'::regclass AND attname='decision_key' AND attgenerated<>'') THEN
        ALTER TABLE pact.proposals DROP COLUMN decision_key;
        ALTER TABLE pact.proposals ADD COLUMN decision_key text;
    END IF;
END
$migration$;

ALTER TABLE pact.tasks ADD COLUMN IF NOT EXISTS task_key text;
ALTER TABLE pact.proposals ADD COLUMN IF NOT EXISTS decision_key text;

UPDATE pact.tasks SET task_key=pact.task_key(board_id,task_number)
    WHERE task_key IS DISTINCT FROM pact.task_key(board_id,task_number);
UPDATE pact.proposals SET decision_key=pact.decision_key(decision_number)
    WHERE decision_key IS DISTINCT FROM pact.decision_key(decision_number);

ALTER TABLE pact.tasks ALTER COLUMN task_key SET NOT NULL;
ALTER TABLE pact.proposals ALTER COLUMN decision_key SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_key_unique ON pact.tasks(task_key);
CREATE UNIQUE INDEX IF NOT EXISTS proposals_key_unique ON pact.proposals(decision_key);

-- A new row gets its key from the current prefixes without the caller having to know them.
CREATE OR REPLACE FUNCTION pact.set_task_key() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    NEW.task_key := pact.task_key(NEW.board_id, NEW.task_number);
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS tasks_key ON pact.tasks;
CREATE TRIGGER tasks_key BEFORE INSERT ON pact.tasks FOR EACH ROW EXECUTE FUNCTION pact.set_task_key();

CREATE OR REPLACE FUNCTION pact.set_decision_key() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
    NEW.decision_key := pact.decision_key(NEW.decision_number);
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS proposals_key ON pact.proposals;
CREATE TRIGGER proposals_key BEFORE INSERT ON pact.proposals FOR EACH ROW EXECUTE FUNCTION pact.set_decision_key();

-- Changing a prefix rewrites the keys that carry it. Called from the application inside the same
-- transaction as the prefix change, so the keys and the setting can never disagree.
CREATE OR REPLACE FUNCTION pact.rekey() RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
    UPDATE pact.tasks SET task_key=pact.task_key(board_id,task_number)
        WHERE task_key IS DISTINCT FROM pact.task_key(board_id,task_number);
    UPDATE pact.proposals SET decision_key=pact.decision_key(decision_number)
        WHERE decision_key IS DISTINCT FROM pact.decision_key(decision_number);
END
$fn$;
