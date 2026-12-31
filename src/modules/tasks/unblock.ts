import { event, type Board } from "./service";
import { OPEN_STATES } from "./decisions";
import { closedStatuses } from "./blockers";
import { actorId, type Actor } from "../identity";
import { transaction, type Transaction } from "../db";
import type { Definition, TaskData } from "./contracts";

export function readyStatus(definition: Definition): string | undefined {
    const live = definition.statuses.filter(status => !status.retired);
    return (live.find(status => status.id === "todo" && status.category === "active")
        ?? live.find(status => status.category === "active")
        ?? live.find(status => status.category === "backlog"))?.id;
}

const blockedStatuses = (definition: Definition) => definition.statuses.filter(s => s.category === "blocked").map(s => s.id);

/** All graph edits lock the board. A release checks task and decision dependencies together. */
async function dependencies(tx: Transaction, taskId: string, definition: Definition) {
    return (await tx.query(`SELECT
        EXISTS(SELECT 1 FROM pact.task_blockers WHERE task_id=$1)
            OR EXISTS(SELECT 1 FROM pact.task_decisions WHERE task_id=$1 AND blocking) AS tracked,
        EXISTS(SELECT 1 FROM pact.task_blockers d JOIN pact.tasks x ON x.id=d.blocker_id
            WHERE d.task_id=$1 AND NOT x.archived AND NOT(x.status_id=ANY($2::text[])))
            OR EXISTS(SELECT 1 FROM pact.task_decisions d JOIN pact.proposals p ON p.id=d.proposal_id
                WHERE d.task_id=$1 AND d.blocking AND p.state=ANY($3::text[])) AS waiting`,
    [taskId, closedStatuses(definition), OPEN_STATES])).rows[0] as { tracked: boolean; waiting: boolean };
}

/** Remember dependency blocks through link removal. A later manual block starts a separate episode. */
export async function reconcileTaskStatus(tx: Transaction, definition: Definition, taskId: string, data: TaskData, previous?: TaskData, hadDependencies = false) {
    if (!blockedStatuses(definition).includes(data.statusId ?? "")) {
        if (data.dependencyBlocked) data.dependencyBlocked = false;
        return false;
    }
    const state = await dependencies(tx, taskId, definition);
    const continuing = previous?.statusId === data.statusId;
    const historical = continuing && previous?.dependencyBlocked === undefined && !state.tracked && !hadDependencies
        && !!(await tx.query(`SELECT 1 FROM pact.tasks t WHERE t.id=$1 AND ${trackedSQL}`, [taskId])).rowCount;
    data.dependencyBlocked = state.tracked || (continuing && (previous?.dependencyBlocked === true || hadDependencies || historical));
    const ready = readyStatus(definition);
    if (!data.dependencyBlocked || state.waiting || !ready) return false;
    data.statusId = ready;
    data.completedAt = null;
    data.dependencyBlocked = false;
    return true;
}

// Older clients recorded link removal in task events. Only evidence from the current blocked episode
// qualifies, so a later manual block cannot inherit an old dependency's release.
const trackedSQL = `(EXISTS(SELECT 1 FROM pact.task_blockers d WHERE d.task_id=t.id)
    OR EXISTS(SELECT 1 FROM pact.task_decisions d WHERE d.task_id=t.id AND d.blocking)
    OR t.data->>'dependencyBlocked'='true'
    OR EXISTS(SELECT 1 FROM pact.events e WHERE e.task_id=t.id AND
        (jsonb_array_length(COALESCE(e.data->'blockedBy'->'before','[]'))>0
         OR (NOT(t.data ? 'dependencyBlocked') AND e.data->'before'->>'statusId'='waiting-on-decision' AND jsonb_array_length(COALESCE(e.data->'decisions'->'removed','[]'))>0))
        AND e.seq>=COALESCE((SELECT max(s.seq) FROM pact.events s WHERE s.task_id=t.id
            AND s.data->'after'->>'statusId'=t.status_id
            AND s.data->'before'->>'statusId' IS DISTINCT FROM s.data->'after'->>'statusId'),0)))`;

const eligibleSQL = `NOT t.archived AND ${trackedSQL}
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.definition->'statuses') s WHERE s->>'id'=t.status_id AND s->>'category'='blocked')
    AND NOT EXISTS(SELECT 1 FROM pact.task_blockers d JOIN pact.tasks x ON x.id=d.blocker_id
        WHERE d.task_id=t.id AND NOT x.archived AND NOT EXISTS(
            SELECT 1 FROM jsonb_array_elements(b.definition->'statuses') s WHERE s->>'id'=x.status_id AND s->>'category' IN ('done','canceled')))
    AND NOT EXISTS(SELECT 1 FROM pact.task_decisions d JOIN pact.proposals p ON p.id=d.proposal_id
        WHERE d.task_id=t.id AND d.blocking AND p.state IN ('draft','open','deferred'))
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(b.definition->'statuses') s
        WHERE s->>'category' IN ('active','backlog') AND COALESCE((s->>'retired')::boolean,false)=false)`;

type Released = { taskId: string; taskKey: string; from: string; to: string };

/** The caller holds this board's row lock before taking any task or event locks. */
export async function releaseBoardTasks(tx: Transaction, board: Pick<Board, "id" | "definition">, actor?: Actor, proposalId?: string, limit = 100, taskIds?: string[]) {
    const rows = (await tx.query(`SELECT t.* FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id
        WHERE t.board_id=$1 AND ${eligibleSQL}
        AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM pact.task_decisions d WHERE d.task_id=t.id AND d.proposal_id=$2 AND d.blocking))
        AND ($4::uuid[] IS NULL OR t.id=ANY($4::uuid[]))
        ORDER BY t.task_number LIMIT $3 FOR UPDATE OF t`, [board.id, proposalId ?? null, limit, taskIds ?? null])).rows;
    const moved: Released[] = [];
    for (const row of rows) {
        const from = row.data.statusId, to = readyStatus(board.definition)!;
        const data = { ...row.data, statusId: to, completedAt: null, dependencyBlocked: false, updatedBy: "service:blockers" };
        const result = (await tx.query("UPDATE pact.tasks SET data=$1,version=version+1,updated_at=now() WHERE id=$2 RETURNING version", [JSON.stringify(data), row.id])).rows[0];
        await event(tx, { serviceId: "blockers" } as Actor, board.id, row.id, "tasks.update", {
            before: row.data, after: data, archived: false, version: result.version, blockersRemoved: true,
            ...(actor ? { triggeredBy: actorId(actor) } : {}), ...(proposalId ? { releasedBy: proposalId } : {}),
        });
        moved.push({ taskId: row.id, taskKey: row.task_key, from, to });
    }
    return moved;
}

/** A completed/archived task checks only its direct dependents. */
export async function releaseTasksBlockedBy(tx: Transaction, actor: Actor, board: Board, taskId: string) {
    const ids = (await tx.query("SELECT task_id FROM pact.task_blockers WHERE blocker_id=$1", [taskId])).rows.map(r => r.task_id);
    return ids.length ? releaseBoardTasks(tx, board, actor, undefined, 100, ids) : [];
}

/** Skip busy boards rather than invert a task writer's board/proposal lock order. The worker retries them. */
export async function releaseTasksFor(tx: Transaction, actor: Actor, proposalId: string): Promise<Released[]> {
    const boards = (await tx.query(`SELECT b.* FROM pact.boards b WHERE NOT b.archived AND EXISTS(
        SELECT 1 FROM pact.task_decisions d JOIN pact.tasks t ON t.id=d.task_id
        WHERE t.board_id=b.id AND d.proposal_id=$1 AND d.blocking)
        ORDER BY b.id FOR UPDATE OF b SKIP LOCKED`, [proposalId])).rows;
    const moved: Released[] = [];
    for (const board of boards) moved.push(...await releaseBoardTasks(tx, board, actor, proposalId));
    return moved;
}

/** Bounded recovery checks only recorded dependency blocks, including links removed by older clients. */
export async function reconcileBlockedTasks(limit = 100) {
    if (process.env.PACT_JOBS_ENABLED !== "true") return { disabled: true };
    const batch = Math.max(1, Math.min(100, Math.floor(limit) || 100));
    return transaction(async tx => {
        const boards = (await tx.query(`SELECT b.* FROM pact.boards b WHERE NOT b.archived
            AND EXISTS(SELECT 1 FROM pact.tasks t WHERE t.board_id=b.id AND ${eligibleSQL})
            ORDER BY b.id LIMIT $1 FOR UPDATE OF b SKIP LOCKED`, [batch])).rows;
        let released = 0;
        for (const board of boards) {
            released += (await releaseBoardTasks(tx, board, undefined, undefined, batch - released)).length;
            if (released >= batch) break;
        }
        return { released };
    });
}
