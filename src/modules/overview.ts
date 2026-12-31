import { z } from "zod";
import { Temporal } from "@js-temporal/polyfill";
import { transaction } from "./db";
import { auth } from "./context/service";
import { authorize, mayNameDeciders, type Actor } from "./identity";
import { availableSQL, callerRefs, memberRefs } from "./tasks/availability";
import { getBoard, readBoards, type Task } from "./tasks/service";
import { awaitingDecisionSQL, currentObjectionSQL } from "./context/actionability";

export const contextTotalsInput = z.object({}).strict();
/** Totals come from complete authorized sets, independently of display page sizes. */
export async function contextTotals(actor: Actor, input: unknown) {
    contextTotalsInput.parse(input ?? {});
    return transaction(async tx => {
        await auth(tx, actor);
        const docs = (await tx.query(`SELECT count(*)::int AS documents,
            count(DISTINCT coalesce(category,'Uncategorized'))::int AS categories
            FROM pact.records WHERE revision>0 AND archived_at IS NULL`)).rows[0];
        const decisions = (await tx.query(`SELECT count(*) FILTER (WHERE NOT (${currentObjectionSQL}))::int AS decisions,
            count(*) FILTER (WHERE ${awaitingDecisionSQL("$1")})::int AS awaiting,
            count(*) FILTER (WHERE p.state='draft')::int AS drafts
            FROM pact.proposals p WHERE p.state IN ('draft','open','deferred')`, [actor.userId])).rows[0];
        // Use the same live authorization as context.triage, including a key's deliberate grants.
        const mayTriage = await mayNameDeciders(tx, actor);
        const { drafts, ...rest } = decisions as { decisions: number; awaiting: number; drafts: number };
        return { ...docs, ...rest, triage: mayTriage ? drafts : 0 } as { documents: number; categories: number; decisions: number; awaiting: number; triage: number };
    });
}

export const taskTotalsInput = z.object({ boardId: z.string().uuid(), forMember: z.string().min(1).max(200).optional() }).strict();
export async function taskTotals(actor: Actor, input: unknown) {
    const args = taskTotalsInput.parse(input);
    return transaction(async tx => {
        const board = await getBoard(tx, actor, args.boardId);
        const refs = args.forMember === undefined ? await callerRefs(tx, actor) : await memberRefs(tx, args.forMember);
        const terminal = board.definition.statuses.filter(s => ["done", "canceled"].includes(s.category)).map(s => s.id);
        const today = Temporal.Now.zonedDateTimeISO(board.timezone).toPlainDate().toString();
        return (await tx.query(`SELECT count(*) FILTER (WHERE assignee_id=$2)::int AS open,
            count(*) FILTER (WHERE assignee_id=$2 AND due_date<$4)::int AS overdue,
            count(*) FILTER (WHERE ${availableSQL("$5")})::int AS available FROM pact.tasks t
            WHERE board_id=$1 AND NOT archived AND NOT(status_id=ANY($3::text[]))`,
            [board.id, args.forMember ?? actor.agentId ?? actor.userId, terminal, today, [...refs]])).rows[0] as { available: number; open: number; overdue: number };
    });
}

export { notificationTotals } from "./notifications/service";

export const overviewInput = z.object({ boardIds: z.array(z.string().uuid()).max(500) }).strict();
export type OverviewTask = Pick<Task, "id" | "task_key"> & { data: Pick<Task["data"], "title" | "dueDate" | "priorityId" | "statusId"> };
export type OverviewPage = {
    boardId: string; assigned: OverviewTask[]; offered: OverviewTask[];
    counts: { open: number; overdue: number; available: number };
};

export async function taskOverview(actor: Actor, input: unknown) {
    const requested = new Set(overviewInput.parse(input).boardIds);
    return transaction(async tx => {
        await authorize(tx, actor);
        const boards = await readBoards(tx, actor);
        const refs = await callerRefs(tx, actor);
        const config = boards.flatMap(board => {
            if (!requested.has(board.id) || board.archived) return [];
            try {
                return [{
                    id: board.id, today: Temporal.Now.zonedDateTimeISO(board.timezone).toPlainDate().toString(),
                    terminal: board.definition.statuses.filter(s => ["done", "canceled"].includes(s.category)).map(s => s.id),
                    priorities: board.definition.priorities.map(p => p.id),
                }];
            } catch {
                // An invalid board definition must not hide the other boards.
                return [];
            }
        });
        // Assigned and offered are disjoint. Rank each set before limiting, so totals cover every match.
        return (await tx.query<OverviewPage>(`WITH boards AS (
            SELECT * FROM jsonb_to_recordset($1) AS b(id uuid,today text,terminal text[],priorities text[])
        ), ranked AS (
            SELECT t.board_id,t.assignee_id IS NOT NULL AS mine,t.due_date<b.today AS overdue,
                row_number() OVER (PARTITION BY t.board_id,t.assignee_id IS NOT NULL
                    ORDER BY t.data->>'dueDate' ASC NULLS LAST,
                        array_position(b.priorities,t.data->>'priorityId') DESC NULLS LAST,t.task_number) AS rank,
                jsonb_build_object('id',t.id,'task_key',t.task_key,'data',jsonb_build_object(
                    'title',t.title,'statusId',t.status_id,'dueDate',t.data->'dueDate','priorityId',t.data->'priorityId')) AS task
            FROM boards b JOIN pact.tasks t ON t.board_id=b.id
            WHERE NOT t.archived AND NOT(t.status_id=ANY(b.terminal))
                AND (t.assignee_id=$2 OR (${availableSQL("$3")}))
        )
        SELECT b.id AS "boardId",
            coalesce(jsonb_agg(task ORDER BY rank) FILTER (WHERE mine AND rank<=8),'[]') AS assigned,
            coalesce(jsonb_agg(task ORDER BY rank) FILTER (WHERE NOT mine AND rank<=4),'[]') AS offered,
            jsonb_build_object('open',count(*) FILTER (WHERE mine),'overdue',count(*) FILTER (WHERE mine AND overdue),
                'available',count(*) FILTER (WHERE NOT mine)) AS counts
        FROM boards b LEFT JOIN ranked r ON r.board_id=b.id GROUP BY b.id ORDER BY b.id`,
        [JSON.stringify(config), actor.agentId ?? actor.userId, [...refs]])).rows;
    });
}
