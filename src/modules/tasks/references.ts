import { z } from "zod";
import { DomainError, fail, transaction, type Transaction } from "../db";
import { authorize, type Actor } from "../identity";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A task named by its ID or its key, such as PACT-40. A key can be checked by eye; a UUID cannot. */
export const taskRef = z.string().trim().min(1).max(200);

/** What a tool publishes for the task it acts on: taskId takes the ID or the key, and taskKey may be sent
 *  beside the ID so the call states both. The handler still parses a UUID, because the operation layer
 *  resolves the reference before the handler runs. */
export function withTaskRef<T extends z.ZodObject>(schema: T, required = true) {
    const ref = taskRef.describe("The task's ID or its key, such as PACT-40");
    return schema.extend({
        taskId: required ? ref : ref.optional(),
        taskKey: taskRef.optional().describe("The task's key. When sent with taskId, both must name the same task"),
    });
}

export async function findOnBoard(tx: Transaction, boardId: string, written: string) {
    const row = (await tx.query(`SELECT id::text AS id,task_key FROM pact.tasks WHERE board_id=$1 AND ${UUID.test(written) ? "id=$2::uuid" : "upper(task_key)=upper($2)"}`, [boardId, written])).rows[0];
    if (!row) fail("NOT_FOUND", `No task ${written} on this board. Name the task by its key, such as PACT-40, or its ID.`);
    return row as { id: string; task_key: string };
}

type Referencing = { boardId?: unknown; taskId?: unknown; taskKey?: unknown };
const needsResolving = (input: Referencing) =>
    input.taskKey !== undefined || (typeof input.taskId === "string" && !UUID.test(input.taskId.trim()));

/** Turn a task key into the task's ID on the named board, before the operation sees its input. A UUID alone
 *  passes through untouched. When a key and an ID are both sent they must name the same task, so an ID copied
 *  from a neighbouring task is caught instead of written to. Lookups need read access to the board, so a key
 *  on a board the caller cannot reach is refused the same way an ID would be. */
export async function resolveTaskReference<T>(actor: Actor, input: T): Promise<T> {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    const args = input as Referencing;
    if (!needsResolving(args)) return input;
    const boardId = z.string().uuid().parse(args.boardId);
    const taskId = args.taskId === undefined ? undefined : taskRef.parse(args.taskId);
    const taskKey = args.taskKey === undefined ? undefined : taskRef.parse(args.taskKey);
    const resolved = await transaction(async tx => {
        await authorize(tx, actor, false, boardId);
        const byId = taskId ? await findOnBoard(tx, boardId, taskId) : undefined;
        const byKey = taskKey ? await findOnBoard(tx, boardId, taskKey) : undefined;
        if (byId && byKey && byId.id !== byKey.id) fail("VALIDATION_ERROR", `taskId ${taskId} is ${byId.task_key}, but taskKey is ${byKey.task_key}. They must name the same task.`, { taskId: byId.task_key, taskKey: byKey.task_key });
        return (byId ?? byKey)!.id;
    });
    const rest: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    delete rest.taskKey;
    return { ...rest, taskId: resolved } as T;
}

/** Assignees are stored as a member number or an agent ID. A handle (with or without @) names either, and is
 *  the same on every instance, where member numbers are not. Anything else that is not a known handle is refused
 *  with the handles that would work. */
export async function resolveAssignee(tx: Transaction, assigneeId: string): Promise<string> {
    const written = assigneeId.trim();
    if (/^\d+$/.test(written) || UUID.test(written)) return written;
    const handle = written.replace(/^@/, "").toLowerCase();
    const person = (await tx.query("SELECT id::text AS id FROM users WHERE handle=$1 AND NOT COALESCE(disabled,false)", [handle])).rows[0];
    if (person) return person.id;
    const agent = (await tx.query("SELECT id::text AS id FROM pact.agents WHERE handle=$1 AND NOT disabled", [handle])).rows[0];
    if (agent) return agent.id;
    const people = (await tx.query("SELECT handle FROM users WHERE handle IS NOT NULL AND NOT COALESCE(disabled,false) ORDER BY handle")).rows.map(r => r.handle as string);
    const agents = (await tx.query("SELECT handle FROM pact.agents WHERE NOT disabled ORDER BY handle")).rows.map(r => r.handle as string);
    const valid = [...people, ...agents];
    const shown = valid.slice(0, 50).map(h => `@${h}`).join(", ");
    fail("VALIDATION_ERROR", `No active member or agent has the handle @${handle}. Assign by handle or member number. Handles here: ${shown}${valid.length > 50 ? ` and ${valid.length - 50} more (members.list)` : ""}`, { field: "assigneeId", value: assigneeId, valid });
}

/** A permalink must give the same answer for a missing task and a board outside the viewer's grant. */
export async function taskDestination(actor: Actor, key: string) {
    if (!/^[a-z0-9_-]+-\d+$/i.test(key) || key.length > 200) return null;
    return transaction(async tx => {
        const row = (await tx.query("SELECT id,board_id FROM pact.tasks WHERE task_key=upper($1)", [key])).rows[0];
        if (!row) return null;
        try {
            await authorize(tx, actor, false, row.board_id);
        } catch (error) {
            if (error instanceof DomainError && ["NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED"].includes(error.code)) return null;
            throw error;
        }
        return `/tasks?boardId=${row.board_id}&taskId=${row.id}`;
    });
}
