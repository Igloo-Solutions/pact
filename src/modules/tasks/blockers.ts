import { z } from "zod";
import { fail, type Transaction } from "../db";
import { actorId, type Actor } from "../identity";
import type { Definition } from "./contracts";

/** A task can wait on other tasks on its board. Completion checks its dependents through unblock.ts;
 *  a dependency-blocked task returns to ready only after all task and decision blockers clear. Priority stays put.
 *
 *  A blocker is named by its task ID or its key. Both sides are on one board, a task never waits on itself, and
 *  the links never form a cycle, because a cycle is work that can never start. */
export const blockerRefs = z.array(z.string().trim().min(1).max(200)).max(50);
export type BlockerRef = { id: string; key: string };
/** A task at the other end of a link, as tasks.get shows it. closed is true when its status is in a done or
 *  canceled category; an archived task is reported but no longer holds anything up. open is neither. */
export type LinkedTask = BlockerRef & { title: string; statusId: string; priorityId: string | null; closed: boolean; archived: boolean; open: boolean };
/** What a listed task holds up: open counts tasks it blocks that are neither closed nor archived, and
 *  highestPriorityId is the one of theirs that comes last in the board's priority order. A task that is itself
 *  closed or archived holds nothing up, so it reports zero whatever still names it. */
export type Blocking = { open: number; highestPriorityId: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The status IDs that mean the work is over, which is when a blocker stops holding anything up. */
export const closedStatuses = (definition: Definition) => definition.statuses.filter(s => ["done", "canceled"].includes(s.category)).map(s => s.id);

/** Resolve what a caller wrote into tasks on this board. A task that exists elsewhere is named in the refusal,
 *  so the caller learns it chose the wrong board rather than a missing task. */
async function resolve(tx: Transaction, boardId: string, written: string[]) {
    const found = new Map<string, { id: string; key: string; archived: boolean }>();
    for (const text of written) {
        const row = (await tx.query(`SELECT id,task_key,board_id,archived FROM pact.tasks WHERE ${UUID.test(text) ? "id=$1::uuid" : "upper(task_key)=upper($1)"}`, [text])).rows[0];
        if (!row) fail("VALIDATION_ERROR", `No task matches ${text}. Name a blocker by its key or its ID.`);
        if (row.board_id !== boardId) fail("VALIDATION_ERROR", `${row.task_key} is on another board. A task can only be blocked by tasks on its own board.`);
        found.set(row.id, { id: row.id, key: row.task_key, archived: row.archived });
    }
    return [...found.values()];
}

/** Replace the set of tasks this one waits on with exactly these. Runs inside the task write, after the board
 *  row is locked, so two saves on one board cannot each add half of a cycle. Returns the set before and after
 *  for the event, and whether anything moved. */
export async function syncBlockers(tx: Transaction, actor: Actor, boardId: string, task: { id: string; task_key: string }, refs: string[]) {
    const wanted = await resolve(tx, boardId, refs);
    const before: BlockerRef[] = (await tx.query("SELECT x.id,x.task_key AS key FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.blocker_id WHERE b.task_id=$1 ORDER BY x.task_number", [task.id])).rows;
    const had = new Set(before.map(b => b.id)), keep = new Set(wanted.map(w => w.id));
    const added = wanted.filter(w => !had.has(w.id)), removed = before.filter(b => !keep.has(b.id));
    for (const blocker of added) {
        if (blocker.id === task.id) fail("VALIDATION_ERROR", `${task.task_key} cannot be blocked by itself.`);
        if (blocker.archived) fail("VALIDATION_ERROR", `${blocker.key} is archived. Restore it before making it a blocker.`);
    }
    if (removed.length) await tx.query("DELETE FROM pact.task_blockers WHERE task_id=$1 AND blocker_id=ANY($2::uuid[])", [task.id, removed.map(r => r.id)]);
    for (const blocker of added) await tx.query("INSERT INTO pact.task_blockers(task_id,blocker_id,actor) VALUES($1,$2,$3)", [task.id, blocker.id, actorId(actor)]);
    // The graph was acyclic before this save and only this task's outgoing links changed, so any cycle now runs
    // through one of the blockers just added. Walk from each of them; reaching this task again is the cycle.
    for (const blocker of added) {
        const loop = (await tx.query(`WITH RECURSIVE reach(id) AS (SELECT $1::uuid UNION SELECT b.blocker_id FROM pact.task_blockers b JOIN reach r ON b.task_id=r.id)
            SELECT 1 FROM reach WHERE id=$2 LIMIT 1`, [blocker.id, task.id])).rowCount;
        if (loop) fail("VALIDATION_ERROR", `${blocker.key} already waits on ${task.task_key}, directly or through other tasks, so ${task.task_key} cannot also wait on ${blocker.key}. That would be a cycle.`);
    }
    const after: BlockerRef[] = wanted.map(({ id, key }) => ({ id, key }));
    return { before, after, touched: added.length + removed.length > 0 };
}

const linkedColumns = `x.id,x.task_key AS key,x.title,x.status_id AS "statusId",x.data->>'priorityId' AS "priorityId",x.archived,x.status_id=ANY($2::text[]) AS closed,NOT (x.archived OR x.status_id=ANY($2::text[])) AS open`;
/** Both directions of one task's links, for tasks.get. */
export async function linkedTasks(tx: Transaction, definition: Definition, taskId: string): Promise<{ blockedBy: LinkedTask[]; blocks: LinkedTask[] }> {
    const closed = closedStatuses(definition);
    const blockedBy = (await tx.query(`SELECT ${linkedColumns} FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.blocker_id WHERE b.task_id=$1 ORDER BY x.task_number`, [taskId, closed])).rows;
    const blocks = (await tx.query(`SELECT ${linkedColumns} FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.task_id WHERE b.blocker_id=$1 ORDER BY x.task_number`, [taskId, closed])).rows;
    return { blockedBy, blocks };
}

/** For a page of listed tasks: what each one waits on, and what each one holds up. Two queries for the page. */
export async function blockersForPage(tx: Transaction, definition: Definition, taskIds: string[]) {
    const blockedBy = new Map<string, (BlockerRef & { open: boolean })[]>(), blocking = new Map<string, Blocking>();
    if (!taskIds.length) return { blockedBy, blocking };
    const closed = closedStatuses(definition);
    const waits = (await tx.query(`SELECT b.task_id,x.id,x.task_key AS key,NOT (x.archived OR x.status_id=ANY($2::text[])) AS open
        FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.blocker_id WHERE b.task_id=ANY($1::uuid[]) ORDER BY x.task_number`, [taskIds, closed])).rows;
    for (const { task_id, ...ref } of waits) blockedBy.set(task_id, [...blockedBy.get(task_id) ?? [], ref]);
    const order = definition.priorities.map(p => p.id);
    const held = (await tx.query(`SELECT b.blocker_id,x.data->>'priorityId' AS priority
        FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.task_id JOIN pact.tasks s ON s.id=b.blocker_id
        WHERE b.blocker_id=ANY($1::uuid[]) AND NOT x.archived AND NOT (x.status_id=ANY($2::text[])) AND NOT s.archived AND NOT (s.status_id=ANY($2::text[]))`, [taskIds, closed])).rows as { blocker_id: string; priority: string | null }[];
    for (const row of held) {
        const current = blocking.get(row.blocker_id) ?? { open: 0, highestPriorityId: null };
        const rank = (id: string | null) => id === null ? -1 : order.indexOf(id);
        blocking.set(row.blocker_id, { open: current.open + 1, highestPriorityId: rank(row.priority) > rank(current.highestPriorityId) ? row.priority : current.highestPriorityId });
    }
    return { blockedBy, blocking };
}
