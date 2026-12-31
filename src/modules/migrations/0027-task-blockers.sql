-- A task can say which tasks it waits on. One row per (task, blocker): task_id cannot finish until blocker_id is
-- done. Both sides are on the same board, and the graph never has a cycle; the write path checks both inside the
-- board's write lock, because a constraint cannot see across rows. Priority is never derived from this: a task keeps
-- the priority a person typed, and the list reports what each task holds up so a reader can sort by it.
--
-- Both keys cascade, so a link never outlives either task. The second index serves the reverse read, what a task
-- blocks, which the board counts for every listed row.
CREATE TABLE IF NOT EXISTS pact.task_blockers (
    task_id uuid NOT NULL REFERENCES pact.tasks(id) ON DELETE CASCADE,
    blocker_id uuid NOT NULL REFERENCES pact.tasks(id) ON DELETE CASCADE,
    actor text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (task_id, blocker_id),
    CHECK (task_id <> blocker_id)
);
CREATE INDEX IF NOT EXISTS task_blockers_blocker ON pact.task_blockers(blocker_id, task_id);
