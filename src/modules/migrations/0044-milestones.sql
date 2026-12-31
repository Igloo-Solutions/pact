-- Milestones: ordered, project-wide targets above priority, each defined by the outcome that is true when it is
-- reached. A top-level task names at most one in data.milestoneId; a subtask follows its parent and stores none.
-- Once a milestone is active its scope is locked: adding a task, or changing its checks, rules or approvers, is a
-- request that every named approver must approve. Milestones are never deleted, only dropped.
CREATE TABLE IF NOT EXISTS pact.milestones (
 id uuid PRIMARY KEY,
 number integer GENERATED ALWAYS AS IDENTITY,
 key text GENERATED ALWAYS AS ('M' || number::text) STORED UNIQUE,
 title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
 outcome text NOT NULL DEFAULT '',
 belongs text NOT NULL DEFAULT '',
 excludes text NOT NULL DEFAULT '',
 owner_id text NOT NULL,
 status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','reached','dropped')),
 position integer NOT NULL,
 target_date date,
 version integer NOT NULL DEFAULT 1,
 created_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 activated_at timestamptz,
 reached_at timestamptz,
 reached_by text,
 -- What the owner accepted as unmet when reaching it anyway: task IDs, check IDs with their wording revision, and why.
 reached_with_exceptions jsonb,
 dropped_at timestamptz,
 dropped_reason text
);
CREATE INDEX IF NOT EXISTS milestones_position ON pact.milestones(position);

-- "Reached when" checks. Rewording a check raises text_revision, and a tick only counts for the wording it was given.
CREATE TABLE IF NOT EXISTS pact.milestone_checks (
 id uuid PRIMARY KEY,
 milestone_id uuid NOT NULL REFERENCES pact.milestones(id),
 position integer NOT NULL,
 text text NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
 text_revision integer NOT NULL DEFAULT 1,
 checked_revision integer,
 checked_by text,
 checked_at timestamptz,
 removed_at timestamptz
);
CREATE INDEX IF NOT EXISTS milestone_checks_milestone ON pact.milestone_checks(milestone_id,position);

-- Named people who must all approve an active milestone's scope changes.
CREATE TABLE IF NOT EXISTS pact.milestone_approvers (
 milestone_id uuid NOT NULL REFERENCES pact.milestones(id),
 user_id text NOT NULL,
 PRIMARY KEY (milestone_id,user_id)
);

-- A change to a locked scope waiting on the approvers: making a milestone active (which approves its starting
-- scope), adding a task once it is active, or changing its checks, rules or approvers.
CREATE TABLE IF NOT EXISTS pact.milestone_requests (
 id uuid PRIMARY KEY,
 number integer GENERATED ALWAYS AS IDENTITY,
 milestone_id uuid NOT NULL REFERENCES pact.milestones(id),
 kind text NOT NULL CHECK (kind IN ('activate','add_task','change')),
 task_id uuid REFERENCES pact.tasks(id),
 check_id uuid REFERENCES pact.milestone_checks(id),
 check_revision integer,
 proposed jsonb,
 reason text NOT NULL DEFAULT '',
 requested_by text NOT NULL,
 milestone_version integer NOT NULL,
 state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','approved','declined','withdrawn','stale')),
 resolution text,
 resolved_by text,
 created_at timestamptz NOT NULL DEFAULT now(),
 resolved_at timestamptz,
 CHECK (kind<>'add_task' OR (task_id IS NOT NULL AND check_id IS NOT NULL AND check_revision IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS milestone_requests_one_task ON pact.milestone_requests(milestone_id,task_id) WHERE state='open' AND kind='add_task';
CREATE UNIQUE INDEX IF NOT EXISTS milestone_requests_one_definition ON pact.milestone_requests(milestone_id) WHERE state='open' AND kind IN ('activate','change');
CREATE INDEX IF NOT EXISTS milestone_requests_open ON pact.milestone_requests(milestone_id,state);

CREATE TABLE IF NOT EXISTS pact.milestone_votes (
 request_id uuid NOT NULL REFERENCES pact.milestone_requests(id),
 user_id text NOT NULL,
 vote text NOT NULL CHECK (vote IN ('approve','decline')),
 reason text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (request_id,user_id)
);

-- One pending agent suggestion per task: a milestone it fits, that it fits none, or a question for a person.
CREATE TABLE IF NOT EXISTS pact.milestone_suggestions (
 -- A new id for every suggestion, including a replacement for the same task, so accepting is tied to what was read.
 id uuid NOT NULL UNIQUE,
 task_id uuid PRIMARY KEY REFERENCES pact.tasks(id),
 milestone_id uuid REFERENCES pact.milestones(id),
 kind text NOT NULL CHECK (kind IN ('fit','no_fit','clarify')),
 reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
 actor text NOT NULL,
 task_version integer NOT NULL,
 milestone_version integer,
 revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((kind='fit')=(milestone_id IS NOT NULL))
);

-- Who reviews tasks that fit no milestone or need a question answered. One row for the project.
CREATE TABLE IF NOT EXISTS pact.milestone_settings (
 id boolean PRIMARY KEY DEFAULT true CHECK (id),
 triage_owner_id text,
 version integer NOT NULL DEFAULT 1
);
INSERT INTO pact.milestone_settings(id) VALUES(true) ON CONFLICT DO NOTHING;

-- Parent IDs are stored in canonical lowercase, so every lookup of a task's children or parent by text agrees.
UPDATE pact.tasks SET data=jsonb_set(data,'{parentId}',to_jsonb(lower(data->>'parentId'))) WHERE data->>'parentId' IS NOT NULL AND data->>'parentId'<>lower(data->>'parentId');
ALTER TABLE pact.tasks ADD COLUMN IF NOT EXISTS milestone_id uuid GENERATED ALWAYS AS ((data->>'milestoneId')::uuid) STORED;
DO $$ BEGIN
 ALTER TABLE pact.tasks ADD CONSTRAINT tasks_milestone_fk FOREIGN KEY (milestone_id) REFERENCES pact.milestones(id) ON DELETE RESTRICT;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
 ALTER TABLE pact.tasks ADD CONSTRAINT tasks_subtask_no_milestone CHECK (milestone_id IS NULL OR data->>'parentId' IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS tasks_milestone ON pact.tasks(milestone_id) WHERE milestone_id IS NOT NULL;
