import { z } from "zod";
import { database, fail } from "../db";
import { authorize, type Actor } from "../identity";
import { canReadTaskContext } from "../visibility";

export const feedQuery = z.object({
    boardId: z.string().uuid(),
    after: z.number().int().nonnegative().default(0),
    /** Upper bound for paging backwards through a newest-first read. Exclusive, like `after`. */
    before: z.number().int().positive().optional(),
    taskId: z.string().uuid().optional(),
    operations: z.array(z.string().max(100)).max(20).optional(),
    actors: z.array(z.string().max(200)).max(20).optional(),
    /** Member or agent ids. Matches every actor string identity writes for them, including their keys. */
    people: z.array(z.string().max(100)).max(30).optional(),
    /** Substring of the key or title of the task an event belongs to. Events with no task never match. */
    search: z.string().max(200).optional(),
    agentsOnly: z.boolean().default(false),
    /** Newest events first, for dashboards. Cursor-based catch-up must leave this false. */
    latest: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(100),
}).strict();
export type FeedQuery = z.infer<typeof feedQuery>;
export type FeedEvent = { id: string; seq: number; board_id: string; task_id: string | null; actor: string; operation: string; data: unknown; created_at: string; task_key: string | null; task_title: string | null };

/** Escape the wildcards Postgres reads in a LIKE pattern, so a reader's text stays literal. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, match => `\\${match}`);

/**
 * Board change feed in commit order. `seq` is assigned under a per-board transaction lock in `event()`,
 * so a consumer that resumes from the last `seq` it saw never skips an event. Events written before
 * migration 0004 received sequence numbers in physical order, which is close to creation order.
 */
export async function listEvents(actor: Actor, input: unknown) {
    const args = feedQuery.parse(input);
    const tx = database();
    await authorize(tx, actor, false, args.boardId);
    if (!(await tx.query("SELECT 1 FROM pact.boards WHERE id=$1", [args.boardId])).rowCount) fail("NOT_FOUND", "Board not found");
    const params: unknown[] = [args.boardId, args.after];
    const bind = (value: unknown) => { params.push(value); return `$${params.length}`; };
    const clauses = ["e.board_id=$1", "e.seq>$2"];
    if (args.before) clauses.push(`e.seq<${bind(args.before)}`);
    if (args.taskId) clauses.push(`e.task_id=${bind(args.taskId)}`);
    if (args.operations?.length) clauses.push(`e.operation=ANY(${bind(args.operations)}::text[])`);
    if (args.actors?.length) clauses.push(`e.actor=ANY(${bind(args.actors)}::text[])`);
    // One person is several actor strings: their own id, an agent id, and `key:<keyId>:<userId>` for whatever
    // they did through a key. Matching `user:<id>` alone would silently drop that person's key traffic.
    if (args.people?.length) {
        const exact = args.people.flatMap(id => [`user:${id}`, `agent:${id}`, `service:${id}`]);
        const keys = args.people.map(id => `key:%:${escapeLike(id)}`);
        clauses.push(`(e.actor=ANY(${bind(exact)}::text[]) OR e.actor LIKE ANY(${bind(keys)}::text[]))`);
    }
    if (args.search?.trim()) { const needle = `%${escapeLike(args.search.trim())}%`; clauses.push(`(t.task_key ILIKE ${bind(needle)} OR t.title ILIKE ${bind(needle)})`); }
    // Who objected to or approved a decision is part of the decision. A reader without documentation access gets those
    // events with no actor (visibility.ts), and a filter by person must not be able to name them back.
    if ((args.actors?.length || args.people?.length || args.agentsOnly) && !canReadTaskContext(actor)) clauses.push("e.operation NOT LIKE 'decision.%'");
    if (args.agentsOnly) clauses.push("(e.actor LIKE 'agent:%' OR e.actor LIKE 'key:%' OR e.actor LIKE 'service:%')");
    const rows: FeedEvent[] = (await tx.query(
        `SELECT e.id,e.seq::int AS seq,e.board_id,e.task_id,e.actor,e.operation,e.data,e.created_at,t.task_key,t.title AS task_title
         FROM pact.events e LEFT JOIN pact.tasks t ON t.id=e.task_id WHERE ${clauses.join(" AND ")} ORDER BY e.seq ${args.latest ? "DESC" : "ASC"} LIMIT ${bind(args.limit + 1)}`, params)).rows;
    const hasMore = rows.length > args.limit;
    const data = hasMore ? rows.slice(0, args.limit) : rows;
    return {
        data, hasMore,
        cursor: data.length ? Math.max(...data.map(event => event.seq)) : args.after,
        oldest: data.length ? Math.min(...data.map(event => event.seq)) : null,
        consistency: "Commit-ordered per board; resume from cursor to receive every later event",
    };
}

/** One Server-Sent Events frame; `id` carries the feed cursor so clients resume with Last-Event-ID. */
export function sseFrame(event: string, data: unknown, id?: number | string): string {
    const body = JSON.stringify(data).split(/\r?\n/).map(line => `data: ${line}`).join("\n");
    return `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\n${body}\n\n`;
}
