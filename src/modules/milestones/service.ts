import { z } from "zod";
import { date } from "../tasks/contracts";
import { transaction, fail, id, hash, receipt, DomainError, type Transaction } from "../db";
import { authorize, actorId, keyBoardIds, type Actor } from "../identity";
import { event } from "../tasks/service";
import { resolveTaskReference, findOnBoard, taskRef } from "../tasks/references";
import { Temporal } from "@js-temporal/polyfill";
import { dateIn, progressOf, taskState, trendOf, waitingStatuses, type ProgressTask } from "./progress";

/**
 * Milestones are ordered, project-wide targets above priority. Each says what is true when it is reached ("Reached
 * when" checks), what belongs and what does not. A top-level task names at most one; a subtask follows its parent.
 *
 * Planned milestones are open: anyone who can edit a task can place it. Making a milestone active needs every named
 * approver, and approves its outcome, checks, rules and tasks as they stand. After that its scope is agreed: adding a
 * task, or changing its checks, rules or approvers, is a request that every approver must approve, and only the owner
 * (or an administrator) takes work out. The owner runs everything else.
 *
 * Besides status, the owner can lock a planned or active milestone: while it is locked no work joins it by any route,
 * scope requests included, until it is unlocked. Closing a milestone is reaching or dropping it; archiving puts a
 * closed one away.
 *
 * An agent's key acts as its sponsor: it may do exactly what the sponsor could do here, and every owner, administrator
 * and approver check evaluates the sponsor. It never votes for anyone but its own sponsor, and every entry it writes
 * records the sponsor, the key and the agent (see delegation()).
 *
 * Lock order, everywhere: boards (by key), then milestones (by ID), then requests and suggestions.
 */

export type MilestoneStatus = "planned" | "active" | "reached" | "dropped";
export type MilestoneCheck = { id: string; text: string; position: number; text_revision: number; checked: boolean; checked_by: string | null; checked_at: string | null };
export type Milestone = {
    id: string; key: string; title: string; outcome: string; belongs: string; excludes: string; owner_id: string; status: MilestoneStatus;
    position: number; target_date: string | null; version: number; created_by: string; created_at: string; updated_at: string;
    activated_at: string | null; reached_at: string | null; reached_by: string | null; reached_with_exceptions: Exceptions | null; dropped_at: string | null; dropped_reason: string | null;
    locked_at: string | null; locked_by: string | null; locked_reason: string | null; archived_at: string | null; archived_by: string | null;
    checks: MilestoneCheck[]; approvers: string[];
};
type MilestoneRow = Omit<Milestone, "checks" | "approvers">;
type Exceptions = { reason: string; by: string; tasks: { id: string; key: string; boardId: string }[]; checks: { id: string; textRevision: number; text: string }[] };

/** A task's milestone, its own or, for a subtask, its parent's. Every count, filter and readiness rule reads this. */
export const effectiveMilestoneSQL = (alias = "t") => `COALESCE(${alias}.milestone_id,(SELECT p.milestone_id FROM pact.tasks p WHERE p.id=(${alias}.data->>'parentId')::uuid))`;
/** Boards holding a milestone's work, and the tasks of its open scope requests and pending suggestions: everything
 *  reaching, dropping or changing its scope can close or stale. Requests and suggestions are only written under their
 *  task's board lock and a share lock on the milestone, so once that milestone is locked for update the set is stable. */
const affectedBoardsSQL = (milestone: string) => `SELECT t.board_id::text AS b FROM pact.tasks t WHERE ${effectiveMilestoneSQL()}=${milestone}
    UNION SELECT t.board_id::text FROM pact.milestone_requests r JOIN pact.tasks t ON t.id=r.task_id WHERE r.milestone_id=${milestone} AND r.state='open'
    UNION SELECT t.board_id::text FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id WHERE s.milestone_id=${milestone}`;
/** The status category of a task on its own board. */
const categorySQL = (alias = "t") => `(SELECT s->>'category' FROM pact.boards b, jsonb_array_elements(b.definition->'statuses') s WHERE b.id=${alias}.board_id AND s->>'id'=${alias}.status_id LIMIT 1)`;

const milestoneRef = z.string().trim().min(1).max(100);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SELECT = "SELECT *,to_char(target_date,'YYYY-MM-DD') AS target_date FROM pact.milestones";

export async function findMilestone(tx: Transaction, ref: string, lock?: "share" | "update"): Promise<MilestoneRow> {
    const text = ref.trim();
    const where = UUID.test(text) ? "id=$1::uuid" : "upper(key)=upper($1)";
    const row = (await tx.query(`${SELECT} WHERE ${where}${lock === "update" ? " FOR UPDATE" : lock === "share" ? " FOR SHARE" : ""}`, [text])).rows[0];
    if (!row) fail("NOT_FOUND", `No milestone matches ${ref}. Name it by its key, such as M1, or its ID (milestones.list).`);
    return row;
}
/** Lock several milestones in ID order, the one order every writer uses. */
export async function lockMilestones(tx: Transaction, ids: (string | null | undefined)[], lock: "share" | "update" = "share"): Promise<Map<string, MilestoneRow>> {
    const wanted = [...new Set(ids.filter((v): v is string => !!v))].sort();
    if (!wanted.length) return new Map();
    const rows: MilestoneRow[] = (await tx.query(`${SELECT} WHERE id=ANY($1::uuid[]) ORDER BY id FOR ${lock === "update" ? "UPDATE" : "SHARE"}`, [wanted])).rows;
    return new Map(rows.map(row => [row.id, row]));
}
/** Lock boards in key order, the first step of the lock order. */
async function lockBoards(tx: Transaction, boardIds: string[]) {
    if (boardIds.length) await tx.query("SELECT id FROM pact.boards WHERE id=ANY($1::uuid[]) ORDER BY key FOR UPDATE", [[...new Set(boardIds)]]);
}
async function details(tx: Transaction, rows: MilestoneRow[]): Promise<Milestone[]> {
    if (!rows.length) return [];
    const ids = rows.map(row => row.id);
    const checks = (await tx.query(`SELECT id,milestone_id,text,position,text_revision,checked_revision=text_revision AS checked,
        CASE WHEN checked_revision=text_revision THEN checked_by END AS checked_by,CASE WHEN checked_revision=text_revision THEN checked_at END AS checked_at
        FROM pact.milestone_checks WHERE milestone_id=ANY($1::uuid[]) AND removed_at IS NULL ORDER BY position,id`, [ids])).rows;
    const approvers = (await tx.query("SELECT milestone_id,user_id FROM pact.milestone_approvers WHERE milestone_id=ANY($1::uuid[]) ORDER BY user_id", [ids])).rows;
    return rows.map(row => ({
        ...row,
        checks: checks.filter(c => c.milestone_id === row.id).map(({ milestone_id: _, ...check }) => ({ ...check, checked: !!check.checked })),
        approvers: approvers.filter(a => a.milestone_id === row.id).map(a => a.user_id),
    }));
}
export async function readMilestone(tx: Transaction, ref: string, lock?: "share" | "update") { return (await details(tx, [await findMilestone(tx, ref, lock)]))[0]; }

/** Who can vote on scope: an enabled member who can edit work (administrator, editor or contributor). The same rule
 *  decides who may be named an approver and whose votes are needed, so nobody is waited on who cannot act. */
const VOTERS = "role::text IN ('admin','editor','contributor') AND NOT COALESCE(disabled,false)";
export async function activeApprovers(tx: Transaction, milestone: Pick<Milestone, "approvers">) {
    if (!milestone.approvers.length) return [];
    const rows = (await tx.query(`SELECT id::text AS id FROM users WHERE id::text=ANY($1::text[]) AND ${VOTERS}`, [milestone.approvers])).rows;
    return milestone.approvers.filter(a => rows.some(r => r.id === a));
}

type Readable = { ids: string[] | null; partial: boolean };
/** The boards a caller reads tasks on. A browser session reads every board; a key reads its granted boards. */
async function readableBoards(tx: Transaction, actor: Actor): Promise<Readable> {
    if (!actor.keyId) return { ids: null, partial: false };
    // A key's grant list can repeat a board or name one that no longer exists, so coverage is counted on real boards.
    const granted = await keyBoardIds(tx, actor.keyId);
    const row = (await tx.query("SELECT array_agg(id::text) FILTER (WHERE id::text=ANY($1::text[])) AS ids,count(*)::int AS total FROM pact.boards", [granted])).rows[0];
    const ids: string[] = row.ids ?? [];
    return { ids, partial: ids.length < row.total };
}
const reads = (boards: Readable, boardId: unknown) => boards.ids === null || (typeof boardId === "string" && boards.ids.includes(boardId));
/** A key acts only on boards it reaches: work on any other board would be changed, or named, on its behalf. People in
 *  the browser read every board. Checked live, under the caller's locks where the set of boards could move. */
async function requireBoards(tx: Transaction, actor: Actor, boardIds: Iterable<string>, what: string) {
    if (!actor.keyId) return;
    const readable = await readableBoards(tx, actor);
    if ([...boardIds].some(b => !reads(readable, b))) fail("FORBIDDEN", `${what} touches work on boards this key cannot reach. Ask your sponsor to do it, or to give the key every board involved.`);
}
/** Text kept in Postgres cannot hold a NUL character; refusing it up front keeps one bad item from failing a batch. */
const cleanText = (max: number) => z.string().trim().max(max).refine(v => !v.includes("\u0000"), "Text cannot contain a NUL character");
/** Refuse, as the item's own error, text Postgres cannot keep. */
function noNul(value: string, field: string) { if (value.includes("\u0000")) fail("VALIDATION_ERROR", `${field} contains a NUL character, which PACT cannot keep.`); }
/** Turn what went wrong with one item of a batch into its own result. Domain and validation errors, and a value
 *  Postgres refused (data and constraint errors), belong to the item, after its savepoint is rolled back; anything else,
 *  such as a lost connection or a deadlock, fails the whole call. */
function itemFailure(error: unknown) {
    if (error instanceof DomainError) return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
    if (error instanceof z.ZodError) return { code: "VALIDATION_ERROR", message: error.issues[0]?.message ?? "This item is not valid." };
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^(22|23)/.test(code)) return { code: "VALIDATION_ERROR", message: "This item could not be stored as sent. Check its text for characters PACT cannot keep." };
    throw error;
}
/** Unattended automation (email intake, the blocker sweep) acts for nobody, so it has no milestone rights. Schedules
 *  and integrations name the member they run for and get that member's rights, like an agent's key. */
function requireSponsor(actor: Actor, what: string) {
    if (actor.serviceId && !actor.userId) fail("FORBIDDEN", `${what} is done by a member or by an agent acting for one; this automation acts for nobody.`);
}
/** An agent acting for its sponsor, recorded on every milestone entry it writes, so history says who asked for it
 *  (the sponsor), which credential carried it and that an agent, not the person, pressed the button. */
export function delegation(actor: Actor): Record<string, unknown> {
    if (!actor.keyId && !actor.serviceId) return {};
    return { delegated: { agent: true, sponsorId: actor.userId ?? null, keyId: actor.keyId ?? null, agentId: actor.agentId ?? null, ...(actor.serviceId ? { serviceId: actor.serviceId } : {}) } };
}
async function role(tx: Transaction, actor: Actor, write = false) { return (await authorize(tx, actor, write)).role as string; }
/** Does this caller run the milestone: its owner or an administrator? A key answers for its sponsor. */
export async function runsMilestone(tx: Transaction, actor: Actor, milestone: Pick<MilestoneRow, "owner_id">) {
    if (actor.serviceId && !actor.userId) return false;
    return milestone.owner_id === actor.userId || (await role(tx, actor)) === "admin";
}
const sponsorNote = (actor: Actor) => actor.keyId ? " This key acts with its sponsor's rights, and its sponsor is neither." : "";
const isClosed = (m: Pick<MilestoneRow, "status">) => m.status === "reached" || m.status === "dropped";
async function requireRunner(tx: Transaction, actor: Actor, milestone: MilestoneRow, what: string) {
    requireSponsor(actor, what);
    await role(tx, actor, true);
    if (!(await runsMilestone(tx, actor, milestone))) fail("FORBIDDEN", `Only ${milestone.key}'s owner or an administrator can ${what.toLowerCase()}.${sponsorNote(actor)}`);
}
async function milestoneEvent(tx: Transaction, actor: Actor, milestone: Pick<MilestoneRow, "id" | "key" | "title">, operation: string, data: Record<string, unknown> = {}, notify: string[] = []) {
    // A person is not told about their own change; a sponsor is told what their agent did for them.
    const self = actor.userId && !actor.keyId ? String(actor.userId) : null;
    await event(tx, actor, null, null, operation, { milestoneId: milestone.id, milestoneKey: milestone.key, title: milestone.title, ...data, ...delegation(actor), notify: [...new Set(notify)].filter(r => r && r !== self) });
}
/** A task's own history entry for a milestone change, with the delegation recorded like the milestone's. */
async function taskEvent(tx: Transaction, actor: Actor, boardId: string, taskId: string, operation: string, data: Record<string, unknown>) {
    await event(tx, actor, boardId, taskId, operation, { ...data, ...delegation(actor) });
}

/** A locked milestone takes no new work. One sentence for every route in, so they all say the same thing. */
export const lockedText = (m: Pick<MilestoneRow, "key" | "locked_reason">) => `${m.key} is locked, so no new work can join it${m.locked_reason ? ` (${m.locked_reason})` : ""}. Place the work on another milestone or leave it in Triage; only ${m.key}'s owner or an administrator can unlock it.`;
function refuseLocked(m: Pick<MilestoneRow, "key" | "locked_at" | "locked_reason">) { if (m.locked_at) fail("VALIDATION_ERROR", lockedText(m), { milestoneKey: m.key, locked: true }); }
/** Is its scope guarded, so only its owner or an administrator takes work out: it is active, or it is locked? */
export const guarded = (m: Pick<MilestoneRow, "status" | "locked_at">) => m.status === "active" || !!m.locked_at;
const guardedWhy = (m: Pick<MilestoneRow, "status">) => m.status === "active" ? "active" : "locked";

// ---------------------------------------------------------------- what a caller may see

/** Exceptions name tasks; a reader limited to some boards sees those on its boards and a count of the rest. */
function projectExceptions(exceptions: Exceptions | null, boards: Readable) {
    if (!exceptions || boards.ids === null) return exceptions;
    // Work on boards the reader cannot see is neither named nor counted; the response is marked partial instead.
    return { ...exceptions, tasks: exceptions.tasks.filter(t => reads(boards, t.boardId)), partial: true };
}
/** A milestone as this caller may see it now, for write results and conflict details as well as reads. */
async function visibleMilestone<T extends Milestone>(tx: Transaction, actor: Actor, milestone: T): Promise<T> { return projectMilestone(milestone, await readableBoards(tx, actor)); }
function projectMilestone<T extends Milestone>(milestone: T, boards: Readable): T {
    return { ...milestone, reached_with_exceptions: projectExceptions(milestone.reached_with_exceptions, boards) as Exceptions | null };
}
/** A request's own snapshot of the activation task set is internal; readers get its size. */
function projectRequest<T extends { proposed: Record<string, unknown> | null }>(request: T, boards?: Readable): T {
    if (!request.proposed) return request;
    // Snapshots, pinned versions and sequence numbers are the server's own bookkeeping and name tasks on every board.
    const { taskIds, taskShape, snapshot, taskVersions, sinceSeq, childIds, ...rest } = request.proposed as { taskIds?: string[]; taskShape?: string; snapshot?: string; taskVersions?: unknown; sinceSeq?: unknown; childIds?: unknown };
    void taskShape; void snapshot; void taskVersions; void sinceSeq; void childIds;
    // The size of the starting scope counts work on every board, so a reader limited to some boards is not told it.
    return { ...request, proposed: { ...rest, ...(taskIds && !boards?.partial ? { taskCount: taskIds.length } : {}) } };
}
/** History entries that touch a task carry its board; a reader limited to some boards sees those on its boards, and
 *  batch counts and exception lists only when it reads every board. */
function projectHistory(row: { data: Record<string, unknown> }, boards: Readable) {
    const { notify: _, ...data } = row.data;
    if (boards.ids === null) return { ...row, data };
    if ("taskId" in data && !reads(boards, data.boardId)) return null;
    const { count: _c, requestIds: _r, taskCount: _t, exceptions, ...rest } = data;
    return { ...row, data: { ...rest, ...(exceptions ? { exceptions: projectExceptions(exceptions as Exceptions, boards) } : {}) } };
}

// ---------------------------------------------------------------- reading

type Counts = { open: number; done: number; canceled: number; total: number };
async function countsByMilestone(tx: Transaction, boards: string[] | null): Promise<Map<string, Counts>> {
    const rows = (await tx.query(`SELECT m AS milestone_id,count(*) FILTER (WHERE cat='done')::int AS done,count(*) FILTER (WHERE cat='canceled')::int AS canceled,count(*)::int AS total
        FROM (SELECT ${effectiveMilestoneSQL()} AS m,${categorySQL()} AS cat FROM pact.tasks t WHERE NOT t.archived AND ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[]))) x
        WHERE m IS NOT NULL GROUP BY m`, [boards])).rows;
    return new Map(rows.map(r => [r.milestone_id, { done: r.done, canceled: r.canceled, total: r.total, open: r.total - r.done - r.canceled }]));
}
/** What progress needs to know about each board: the statuses that mean "not started" (where a board has only one active
 *  status, work in hand sits there too, so it counts as under way unless its name says to do), and today's date there,
 *  read from its time zone the way the task list reads it. */
async function boardFacts(tx: Transaction) {
    const rows = (await tx.query("SELECT id,definition,timezone,archived FROM pact.boards")).rows, at = Temporal.Now.instant();
    return new Map(rows.map(b => [b.id as string, { waiting: waitingStatuses(b.definition), today: dateIn(b.timezone, at), archived: b.archived as boolean }]));
}
/** Each milestone's tasks, reduced to what its progress is worked out from, and today's date for judging targets: the
 *  earliest date on any board in use that the caller reads, so a target is only missed once the day is over for every team. */
async function progressTasks(tx: Transaction, milestoneIds: string[], boards: string[] | null) {
    const rows = (await tx.query(`SELECT * FROM (SELECT ${effectiveMilestoneSQL()} AS m,${categorySQL()} AS category,t.board_id,t.status_id,t.due_date,t.data->>'completedAt' AS completed_at
        FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id WHERE NOT t.archived AND ($2::text[] IS NULL OR t.board_id::text=ANY($2::text[]))) x WHERE m=ANY($1::uuid[])`, [milestoneIds, boards])).rows;
    const facts = await boardFacts(tx), tasks = new Map<string, ProgressTask[]>(milestoneIds.map(m => [m, []]));
    for (const r of rows) { const board = facts.get(r.board_id)!; tasks.get(r.m)!.push({ state: taskState(r.category, r.status_id, board.waiting), dueDate: r.due_date || null, completedAt: r.completed_at, today: board.today }); }
    const today = [...facts].filter(([id, b]) => !b.archived && (!boards || boards.includes(id))).map(([, b]) => b.today).sort()[0] ?? dateIn("UTC");
    return { tasks, today, facts };
}
const progressFor = (m: Milestone, tasks: ProgressTask[], today: string, partial: boolean) => progressOf({ status: m.status, targetDate: m.target_date, checks: m.checks, createdAt: m.created_at, activatedAt: m.activated_at }, tasks, today, Date.now(), partial);

/** Open top-level tasks with no milestone: the Triage queue's unplaced work. */
const unplacedSQL = `t.data->>'parentId' IS NULL AND t.milestone_id IS NULL AND NOT t.archived AND COALESCE(${categorySQL()},'') NOT IN ('done','canceled')
    AND NOT EXISTS (SELECT 1 FROM pact.boards b WHERE b.id=t.board_id AND b.archived)`;

export const listMilestonesInput = z.object({ includeClosed: z.boolean().default(true), includeArchived: z.boolean().default(false), summary: z.boolean().default(false) }).strict();
export async function listMilestones(actor: Actor, input: unknown) {
    const args = listMilestonesInput.parse(input ?? {});
    return transaction(async tx => {
        // One snapshot, so the counts and the progress beside them cannot disagree.
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await authorize(tx, actor);
        const boards = await readableBoards(tx, actor);
        const rows: MilestoneRow[] = (await tx.query(`${SELECT} WHERE ($1 OR status IN ('planned','active')) AND ($2 OR archived_at IS NULL) ORDER BY position,number`, [args.includeClosed, args.includeArchived])).rows;
        // A picker needs names and states; the counts, progress and queue totals take most of the work, so they are left out.
        if (args.summary) return { data: (await details(tx, rows)).map(m => projectMilestone(m, boards)), summary: true };
        const archivedCount = Number((await tx.query("SELECT count(*)::int AS n FROM pact.milestones WHERE archived_at IS NOT NULL")).rows[0].n);
        const progress = await progressTasks(tx, rows.map(r => r.id), boards.ids);
        const counts = await countsByMilestone(tx, boards.ids);
        const pending = (await tx.query(`SELECT s.milestone_id,count(*)::int AS n FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id WHERE ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[])) GROUP BY s.milestone_id`, [boards.ids])).rows;
        const requests = (await tx.query(`SELECT r.milestone_id,count(*)::int AS n FROM pact.milestone_requests r LEFT JOIN pact.tasks t ON t.id=r.task_id
            WHERE r.state='open' AND (r.task_id IS NULL OR $1::text[] IS NULL OR t.board_id::text=ANY($1::text[])) GROUP BY r.milestone_id`, [boards.ids])).rows;
        const unplaced = Number((await tx.query(`SELECT count(*)::int AS n FROM pact.tasks t WHERE ${unplacedSQL} AND ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[]))`, [boards.ids])).rows[0].n);
        const settings = (await tx.query("SELECT triage_owner_id,version FROM pact.milestone_settings WHERE id")).rows[0] ?? { triage_owner_id: null, version: 1 };
        // Who may own or approve a milestone, so pickers offer only people who can act.
        const eligible = (await tx.query(`SELECT id::text AS id FROM users WHERE ${VOTERS} ORDER BY id`)).rows.map(r => r.id as string);
        const data = (await details(tx, rows)).map(m => ({
            ...projectMilestone(m, boards), counts: counts.get(m.id) ?? { open: 0, done: 0, canceled: 0, total: 0 },
            progress: progressFor(m, progress.tasks.get(m.id) ?? [], progress.today, !!boards.partial),
            suggestions: pending.find(p => p.milestone_id === m.id)?.n ?? 0, openRequests: requests.find(r => r.milestone_id === m.id)?.n ?? 0,
        }));
        return {
            data, archivedCount, unplaced, unplacedSuggestions: pending.find(p => p.milestone_id === null)?.n ?? 0,
            triageOwnerId: settings.triage_owner_id, settingsVersion: settings.version, eligibleMembers: eligible,
            ...(boards.partial ? { partial: true, coverage: "Counts and progress include only the boards this key can read." } : {}),
        };
    });
}

/** What still stands between a milestone and reaching it: open work (on every board) and checks not ticked for their
 *  current wording. Shared by the milestone page and reaching, so both say the same thing. */
export async function readiness(tx: Transaction, milestone: Milestone) {
    const open = (await tx.query(`SELECT t.id,t.task_key,t.board_id FROM pact.tasks t WHERE ${effectiveMilestoneSQL()}=$1 AND NOT t.archived AND COALESCE(${categorySQL()},'') NOT IN ('done','canceled') ORDER BY t.task_number`, [milestone.id])).rows as { id: string; task_key: string; board_id: string }[];
    const unchecked = milestone.checks.filter(c => !c.checked).map(c => ({ id: c.id, text: c.text, textRevision: c.text_revision }));
    return { ready: open.length === 0 && unchecked.length === 0 && milestone.checks.length > 0, openTasks: open, uncheckedChecks: unchecked, noChecks: milestone.checks.length === 0 };
}

async function requestsFor(tx: Transaction, milestoneIds: string[], boards: string[] | null, states: string[], limit = 200, offset = 0) {
    const readable: Readable = { ids: boards, partial: boards !== null };
    const rows = (await tx.query(`SELECT r.*,t.task_key,t.title AS task_title,t.board_id,c.text AS check_text,c.text_revision AS check_current_revision,c.removed_at AS check_removed_at,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',v.user_id,'vote',v.vote,'reason',v.reason,'at',v.created_at,'viaAgent',v.key_id IS NOT NULL,'agentId',v.agent_id) ORDER BY v.created_at) FROM pact.milestone_votes v WHERE v.request_id=r.id),'[]'::jsonb) AS votes
        FROM pact.milestone_requests r LEFT JOIN pact.tasks t ON t.id=r.task_id LEFT JOIN pact.milestone_checks c ON c.id=r.check_id
        WHERE r.milestone_id=ANY($1::uuid[]) AND r.state=ANY($2::text[]) AND (r.task_id IS NULL OR $3::text[] IS NULL OR t.board_id::text=ANY($3::text[]))
        ORDER BY r.created_at DESC,r.number DESC LIMIT $4 OFFSET $5`, [milestoneIds, states, boards, limit, offset])).rows;
    return rows.map(({ check_current_revision, check_removed_at, ...r }) => projectRequest({ ...r, checkCurrent: r.check_id ? !check_removed_at && check_current_revision === r.check_revision : null }, readable));
}

export const getMilestoneInput = z.object({ milestoneId: milestoneRef, historyLimit: z.number().int().min(1).max(200).default(50) }).strict();
export async function getMilestone(actor: Actor, input: unknown) {
    const args = getMilestoneInput.parse(input);
    return transaction(async tx => {
        // Coverage and readiness are read in one snapshot, so a board created meanwhile cannot slip into the counts.
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await authorize(tx, actor);
        const boards = await readableBoards(tx, actor);
        const milestone = await readMilestone(tx, args.milestoneId);
        const progress = await progressTasks(tx, [milestone.id], boards.ids), counted = progress.tasks.get(milestone.id) ?? [];
        const tasks = (await tx.query(`SELECT t.id,t.task_key,t.board_id,b.name AS board_name,t.title,t.status_id,t.assignee_id,t.data->>'priorityId' AS priority_id,t.due_date,t.data->>'completedAt' AS completed_at,t.data->>'parentId' AS parent_id,(SELECT p.task_key FROM pact.tasks p WHERE p.id=(t.data->>'parentId')::uuid) AS parent_key,t.version,${categorySQL()} AS category
            FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id WHERE ${effectiveMilestoneSQL()}=$1 AND NOT t.archived AND ($2::text[] IS NULL OR t.board_id::text=ANY($2::text[]))
            ORDER BY b.name,t.task_number`, [milestone.id, boards.ids])).rows
            .map(({ due_date, ...t }) => ({ ...t, due_date: due_date || null, state: taskState(t.category, t.status_id, progress.facts.get(t.board_id)!.waiting), overdue: !!due_date && due_date < progress.facts.get(t.board_id)!.today && !["done", "canceled"].includes(t.category ?? "") }));
        const ready = await readiness(tx, milestone);
        const requests = await requestsFor(tx, [milestone.id], boards.ids, ["open", "approved", "declined", "withdrawn", "stale"], 100);
        const suggestions = (await tx.query(`SELECT s.*,t.task_key,t.title AS task_title,t.board_id FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id
            WHERE s.milestone_id=$1 AND ($2::text[] IS NULL OR t.board_id::text=ANY($2::text[])) ORDER BY s.created_at`, [milestone.id, boards.ids])).rows;
        // A reader limited to some boards sees entries about tasks on its boards and entries about the milestone itself;
        // batches, which may come from any board, are left out. Filtered in SQL, so the page is always full.
        const history = (await tx.query(`SELECT id,actor,operation,data,created_at FROM pact.events WHERE board_id IS NULL AND operation LIKE 'milestone.%' AND data->>'milestoneId'=$1 AND NOT data ? 'batch'
            AND ($2::text[] IS NULL OR data->>'boardId'=ANY($2::text[]) OR (NOT data ? 'taskId' AND NOT data ? 'boardId' AND NOT data ? 'count' AND NOT data ? 'requestIds'))
            ORDER BY created_at DESC,id DESC LIMIT $3`, [milestone.id, boards.ids, args.historyLimit])).rows
            .map(row => projectHistory(row, boards)).filter(row => row !== null);
        const visibleOpen = ready.openTasks.filter(t => reads(boards, t.board_id));
        return {
            ...projectMilestone(milestone, boards), tasks, suggestions, requests, history,
            progress: { ...progressFor(milestone, counted, progress.today, !!boards.partial), trend: trendOf(counted, progress.today) },
            // A reader limited to some boards cannot know whether work elsewhere is open, so its readiness is partial.
            readiness: boards.partial
                ? { ready: null, partial: true, openTasks: visibleOpen.map(t => ({ id: t.id, taskKey: t.task_key, boardId: t.board_id })), uncheckedChecks: ready.uncheckedChecks, noChecks: ready.noChecks }
                : { ...ready, openTasks: visibleOpen.map(t => ({ id: t.id, taskKey: t.task_key, boardId: t.board_id })), openTaskCount: ready.openTasks.length },
            ...(boards.partial ? { partial: true } : {}),
        };
    });
}

// ---------------------------------------------------------------- defining

const checkInput = z.object({ id: z.string().uuid().optional(), text: z.string().trim().min(1).max(500) }).strict();
const definitionFields = {
    title: z.string().trim().min(1).max(200), outcome: z.string().max(20000), belongs: z.string().max(10000), excludes: z.string().max(10000),
    ownerId: z.string().min(1).max(100), targetDate: date.nullable(), approvers: z.array(z.string().min(1).max(100)).max(20), checks: z.array(checkInput).max(50),
};
export const saveMilestoneInput = z.object({
    milestoneId: milestoneRef.optional(), expectedVersion: z.number().int().positive().optional(),
    ...Object.fromEntries(Object.entries(definitionFields).map(([key, schema]) => [key, schema.optional()])) as { [K in keyof typeof definitionFields]: z.ZodOptional<(typeof definitionFields)[K]> },
    reason: z.string().trim().max(2000).optional(), idempotencyKey: z.string().min(1).max(200),
}).strict();
/** Fields of an active milestone that are its scope: changing them needs every approver. */
const LOCKED = ["outcome", "belongs", "excludes", "approvers", "checks"] as const;

/** Each existing check appears once in a definition; two entries for one check would save as one. */
function distinctChecks(checks: { id?: string }[]) {
    const ids = checks.flatMap(c => c.id ? [c.id.toLowerCase()] : []);
    if (new Set(ids).size !== ids.length) fail("VALIDATION_ERROR", "A check appears twice. Send each existing check once, with its id.");
}
/** Close open requests that no longer apply, telling whoever filed them and the approvers who were asked. */
async function staleRequests(tx: Transaction, actor: Actor, milestoneId: string, where: string, params: unknown[], reason: string) {
    const rows = (await tx.query(`UPDATE pact.milestone_requests SET state='stale',resolution=$1,resolved_at=now() WHERE state='open' AND milestone_id=$2 AND ${where} RETURNING id,kind,requested_by,requester_sponsor`, [reason, milestoneId, ...params])).rows as { id: string; kind: string; requested_by: string; requester_sponsor: string | null }[];
    if (!rows.length) return;
    const milestone = await readMilestone(tx, milestoneId);
    await milestoneEvent(tx, actor, milestone, "milestone.request_stale", { requestIds: rows.map(r => r.id), kinds: [...new Set(rows.map(r => r.kind))], count: rows.length, reason },
        [...rows.map(r => requesterOf(r)).filter((r): r is string => !!r), ...await activeApprovers(tx, milestone)]);
}
async function writeChecks(tx: Transaction, actor: Actor, milestoneId: string, checks: z.infer<typeof checkInput>[]) {
    distinctChecks(checks);
    const existing = (await tx.query("SELECT id,text FROM pact.milestone_checks WHERE milestone_id=$1 AND removed_at IS NULL", [milestoneId])).rows as { id: string; text: string }[];
    const kept = new Set<string>(), changed: string[] = [];
    for (const [position, check] of checks.entries()) {
        const current = check.id ? existing.find(e => e.id === check.id) : undefined;
        if (check.id && !current) fail("VALIDATION_ERROR", `Check ${check.id} is not one of this milestone's current checks. Leave id out to add a new check.`);
        if (current) {
            kept.add(current.id);
            // A reworded check is a different promise: it gets a new revision and loses any tick it had.
            if (current.text !== check.text) { changed.push(current.id); await tx.query("UPDATE pact.milestone_checks SET text=$2,text_revision=text_revision+1,position=$3 WHERE id=$1", [current.id, check.text, position]); }
            else await tx.query("UPDATE pact.milestone_checks SET position=$2 WHERE id=$1", [current.id, position]);
        } else await tx.query("INSERT INTO pact.milestone_checks(id,milestone_id,position,text) VALUES($1,$2,$3,$4)", [id(), milestoneId, position, check.text]);
    }
    const removed = existing.filter(e => !kept.has(e.id)).map(e => e.id);
    if (removed.length) await tx.query("UPDATE pact.milestone_checks SET removed_at=now() WHERE id=ANY($1::uuid[])", [removed]);
    // A pending request that cites a check whose wording moved, or that is gone, no longer says what the approvers would approve.
    const moved = [...changed, ...removed];
    if (moved.length) await staleRequests(tx, actor, milestoneId, "kind='add_task' AND check_id=ANY($3::uuid[])", [moved], "The check it cites was reworded or removed. File it again naming a current check.");
}
/** An owner runs the milestone, so must be able to act: the same rule as approvers. */
async function eligibleOwner(tx: Transaction, owner: string) {
    if (!(await activeApprovers(tx, { approvers: [owner] })).length) fail("VALIDATION_ERROR", "A milestone's owner must be an enabled member who can edit work (administrator, editor or contributor).");
}
/** An approver list names distinct, enabled members, at least one when the milestone needs approvals at all. */
async function validApprovers(tx: Transaction, approvers: string[], required: boolean) {
    if (required && !approvers.length) fail("VALIDATION_ERROR", "Name at least one approver. Once a milestone is active, its scope changes need every approver, so it cannot be left with none.");
    if (new Set(approvers).size !== approvers.length) fail("VALIDATION_ERROR", "Name each approver once");
    const eligible = await activeApprovers(tx, { approvers });
    const not = approvers.filter(a => !eligible.includes(a));
    if (not.length) fail("VALIDATION_ERROR", "Approvers vote on scope, so each must be an enabled member who can edit work (administrator, editor or contributor). A reader cannot be an approver.", { notEligible: not });
}

export async function saveMilestone(actor: Actor, input: unknown) {
    const args = saveMilestoneInput.parse(input);
    requireSponsor(actor, "Creating and editing milestones");
    return transaction(async tx => receipt(tx, actorId(actor), "milestones.save", args.idempotencyKey, args, async () => {
        await role(tx, actor, true);
        if (!args.milestoneId) {
            if (!args.title) fail("VALIDATION_ERROR", "A milestone needs a title");
            const owner = args.ownerId ?? String(actor.userId);
            await eligibleOwner(tx, owner);
            await validApprovers(tx, args.approvers ?? [], false);
            await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.milestones:order',0))");
            const position = Number((await tx.query("SELECT COALESCE(max(position),0)+1 AS p FROM pact.milestones")).rows[0].p);
            const row = (await tx.query(`INSERT INTO pact.milestones(id,title,outcome,belongs,excludes,owner_id,position,target_date,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
                [id(), args.title, args.outcome ?? "", args.belongs ?? "", args.excludes ?? "", owner, position, args.targetDate ?? null, actorId(actor)])).rows[0];
            for (const approver of args.approvers ?? []) await tx.query("INSERT INTO pact.milestone_approvers(milestone_id,user_id) VALUES($1,$2)", [row.id, approver]);
            await writeChecks(tx, actor, row.id, args.checks ?? []);
            const milestone = await readMilestone(tx, row.id);
            await milestoneEvent(tx, actor, milestone, "milestone.created", { status: "planned" });
            return { milestone };
        }
        const current = await readMilestone(tx, args.milestoneId, "update");
        if (!(await runsMilestone(tx, actor, current))) fail("FORBIDDEN", `Only ${current.key}'s owner or an administrator can edit it.`);
        if (args.expectedVersion === undefined) fail("VALIDATION_ERROR", "Send expectedVersion when editing a milestone");
        if (current.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${current.key} changed; reload it before editing`, { current: await visibleMilestone(tx, actor, current) });
        if (current.status === "reached" || current.status === "dropped") fail("VALIDATION_ERROR", `${current.key} is ${current.status}. Its definition is kept as it was.`);
        if (args.ownerId !== undefined) await eligibleOwner(tx, args.ownerId);
        // Free edits: the name, the date and who runs it. Scope edits on an active milestone become a request.
        const scopeChanges: Record<string, unknown> = {};
        for (const key of LOCKED) if (args[key] !== undefined) scopeChanges[key] = args[key];
        if (args.approvers) await validApprovers(tx, args.approvers, current.status === "active");
        // An active milestone always has an approver besides its owner, so nobody runs and approves its scope alone.
        const owner = args.ownerId ?? current.owner_id, approvers = args.approvers ?? current.approvers;
        if (current.status === "active" && !approvers.some(a => a !== owner)) fail("VALIDATION_ERROR", `${current.key} needs at least one approver besides its owner.`);
        const lockedChange = current.status === "active" && Object.keys(scopeChanges).length > 0;
        await tx.query("UPDATE pact.milestones SET title=$2,target_date=$3,owner_id=$4,version=version+1,updated_at=now() WHERE id=$1",
            [current.id, args.title ?? current.title, args.targetDate === undefined ? current.target_date : args.targetDate, args.ownerId ?? current.owner_id]);
        let request: unknown;
        const stranded = lockedChange && !(await activeApprovers(tx, current)).length;
        if (stranded) {
            // Nobody named can vote, so no request could ever pass. An administrator restores approvers directly; that
            // is all this save may change, and it is recorded as a recovery.
            if ((await role(tx, actor)) !== "admin") fail("FORBIDDEN", `${current.key} has no approver who can vote. An administrator must name new approvers before anything else changes.`);
            const freeChanges = (args.ownerId !== undefined && args.ownerId !== current.owner_id) || (args.title !== undefined && args.title !== current.title) || (args.targetDate !== undefined && args.targetDate !== current.target_date);
            if (Object.keys(scopeChanges).some(key => key !== "approvers") || !args.approvers || freeChanges) fail("VALIDATION_ERROR", `${current.key} has no approver who can vote. Name new approvers on their own first; other scope changes then go to them.`);
            await replaceApprovers(tx, current.id, args.approvers);
            // A change still waiting was put to approvers who can no longer vote; the new approvers are asked afresh.
            await staleRequests(tx, actor, current.id, "kind='change'", [], "The milestone's approvers were replaced because none could vote. Request the change again.");
            const milestone = await readMilestone(tx, current.id);
            await milestoneEvent(tx, actor, milestone, "milestone.approvers_recovered", { before: current.approvers, after: args.approvers, reason: args.reason ?? "" }, args.approvers);
            return { milestone, hints: [`${current.key} had no approver who could vote. Its approvers were replaced directly and the recovery was recorded.`] };
        }
        // On an active milestone only the owner changes directly. A change request already waiting was agreed with the old
        // owner, so it goes stale first; a request opened in this same save is agreed with the new one.
        const handedOver = current.status === "active" && args.ownerId !== undefined && args.ownerId !== current.owner_id;
        if (handedOver) await staleRequests(tx, actor, current.id, "kind='change'", [], "The milestone was handed to another owner after this change was requested. Request it again.");
        if (lockedChange) {
            const proposed = normalizedChange(current, scopeChanges);
            if (!Object.keys(proposed).length) fail("VALIDATION_ERROR", "That changes nothing in the milestone's scope.");
            const asSaved = { ...current, owner_id: args.ownerId ?? current.owner_id };
            request = projectRequest(await openRequest(tx, actor, asSaved, { kind: "change", proposed: { ...proposed, scopeHash: scopeHash(asSaved) }, reason: args.reason ?? "" }));
        } else if (Object.keys(scopeChanges).length) {
            await tx.query("UPDATE pact.milestones SET outcome=$2,belongs=$3,excludes=$4 WHERE id=$1", [current.id, args.outcome ?? current.outcome, args.belongs ?? current.belongs, args.excludes ?? current.excludes]);
            if (args.approvers) await replaceApprovers(tx, current.id, args.approvers);
            if (args.checks) await writeChecks(tx, actor, current.id, args.checks);
        }
        const milestone = await readMilestone(tx, current.id);
        if (suggestionBasis(milestone) === suggestionBasis(current)) await keepSuggestionsCurrent(tx, current.id, current.version, milestone.version);
        // An activation waiting on approval was asked about the definition as it was; changing what it approves voids it.
        if (current.status === "planned" && scopeHash(milestone) !== scopeHash(current)) await staleRequests(tx, actor, current.id, "kind='activate'", [], "The milestone's outcome, rules, owner, approvers or checks were edited after activation was requested. Request it again.");
        await milestoneEvent(tx, actor, milestone, "milestone.updated", { before: pick(current), after: pick(milestone), ...(lockedChange ? { requested: true } : {}) });
        return { milestone, ...(request ? { request, hints: [`${current.key} is active, so its approvers decide its scope. The changes to ${Object.keys(scopeChanges).join(", ")} wait for every approver.`] } : {}) };
    }));
}
/** What approving a milestone's definition covers: its outcome, rules, owner, approvers and each check's wording. Its
 *  title and date are not part of it, so editing those never voids a request waiting on approvers; handing it to
 *  another owner does, since who runs it is part of what was agreed. */
function scopeHash(m: Milestone) {
    return hash({ outcome: m.outcome, belongs: m.belongs, excludes: m.excludes, owner: m.owner_id, approvers: [...m.approvers].sort(), checks: m.checks.map(c => ({ id: c.id, revision: c.text_revision })) });
}
/** What an agent judged a suggestion on: the outcome, the rules and the checks' wording. Renaming the milestone, moving
 *  its date or changing who runs or approves it leaves a suggestion as good as it was. */
function suggestionBasis(m: Milestone) {
    return hash({ outcome: m.outcome, belongs: m.belongs, excludes: m.excludes, checks: m.checks.map(c => ({ id: c.id, revision: c.text_revision })) });
}
/** Carry suggestions that were current before an edit over to the version it made; ones already stale stay stale. */
async function keepSuggestionsCurrent(tx: Transaction, milestoneId: string, from: number, to: number) {
    await tx.query("UPDATE pact.milestone_suggestions SET milestone_version=$2 WHERE milestone_id=$1 AND milestone_version=$3", [milestoneId, to, from]);
}
/** Would this owner and these approvers leave someone besides the owner able to vote? Checked again when a request is
 *  applied, since the owner or the approvers may have changed while it waited. */
async function approvedByOthers(tx: Transaction, owner: string, approvers: string[]) {
    return (await activeApprovers(tx, { approvers })).some(a => a !== owner);
}
function pick(m: Milestone) { return { title: m.title, outcome: m.outcome, belongs: m.belongs, excludes: m.excludes, ownerId: m.owner_id, targetDate: m.target_date, approvers: m.approvers, checks: m.checks.map(c => ({ id: c.id, text: c.text })) }; }
async function replaceApprovers(tx: Transaction, milestoneId: string, approvers: string[]) {
    await tx.query("DELETE FROM pact.milestone_approvers WHERE milestone_id=$1", [milestoneId]);
    for (const approver of approvers) await tx.query("INSERT INTO pact.milestone_approvers(milestone_id,user_id) VALUES($1,$2)", [milestoneId, approver]);
}
/** Only what differs from the current definition goes into a change request. */
function normalizedChange(current: Milestone, changes: Record<string, unknown>) {
    const proposed: Record<string, unknown> = {};
    for (const key of ["outcome", "belongs", "excludes"] as const) if (changes[key] !== undefined && changes[key] !== current[key]) proposed[key] = changes[key];
    if (changes.approvers && JSON.stringify([...(changes.approvers as string[])].sort()) !== JSON.stringify([...current.approvers].sort())) proposed.approvers = changes.approvers;
    if (changes.checks) {
        const next = (changes.checks as { id?: string; text: string }[]).map(c => ({ ...(c.id ? { id: c.id } : {}), text: c.text }));
        distinctChecks(next);
        for (const check of next) if (check.id && !current.checks.some(c => c.id === check.id)) fail("VALIDATION_ERROR", `Check ${check.id} is not one of this milestone's current checks.`);
        if (!next.length) fail("VALIDATION_ERROR", "An active milestone keeps at least one \"Reached when\" check.");
        if (JSON.stringify(next) !== JSON.stringify(current.checks.map(c => ({ id: c.id, text: c.text })))) proposed.checks = next;
    }
    return proposed;
}

export const moveMilestoneInput = z.object({ milestoneId: milestoneRef, direction: z.enum(["up", "down"]), idempotencyKey: z.string().min(1).max(200) }).strict();
export async function moveMilestone(actor: Actor, input: unknown) {
    const args = moveMilestoneInput.parse(input);
    requireSponsor(actor, "Reordering milestones");
    return transaction(async tx => receipt(tx, actorId(actor), "milestones.move", args.idempotencyKey, args, async () => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.milestones:order',0))");
        const current = await findMilestone(tx, args.milestoneId);
        await requireRunner(tx, actor, current, "Reorder it");
        // Reached and dropped milestones are history, not plans: reordering steps over them.
        const neighbour = (await tx.query(`SELECT id,position,owner_id FROM pact.milestones WHERE status IN ('planned','active') AND position ${args.direction === "up" ? "<" : ">"} $1 ORDER BY position ${args.direction === "up" ? "DESC" : "ASC"} LIMIT 1`, [current.position])).rows[0];
        if (!neighbour) return { moved: false };
        // Swapping moves the neighbour too, so its owner (or an administrator) must be the one doing it.
        if (!(await runsMilestone(tx, actor, neighbour))) fail("FORBIDDEN", "Reordering swaps two milestones. Only someone who runs both, or an administrator, can do it.");
        // Both rows locked in ID order, like every other writer.
        await lockMilestones(tx, [current.id, neighbour.id], "update");
        await tx.query("UPDATE pact.milestones SET position=$2,updated_at=now() WHERE id=$1", [current.id, neighbour.position]);
        await tx.query("UPDATE pact.milestones SET position=$2,updated_at=now() WHERE id=$1", [neighbour.id, current.position]);
        await milestoneEvent(tx, actor, current, "milestone.moved", { direction: args.direction });
        return { moved: true };
    }));
}

export const tickInput = z.object({ milestoneId: milestoneRef, checkId: z.string().uuid(), checked: z.boolean(), textRevision: z.number().int().positive() }).strict();
/** The owner ticks a "Reached when" check once it is proven. A tick holds for the wording it was given. */
export async function tickCheck(actor: Actor, input: unknown) {
    const args = tickInput.parse(input);
    return transaction(async tx => {
        const milestone = await findMilestone(tx, args.milestoneId, "update");
        await requireRunner(tx, actor, milestone, "Tick its checks");
        if (isClosed(milestone)) fail("VALIDATION_ERROR", `Checks are ticked while a milestone is open; ${milestone.key} is ${milestone.status}.`);
        const check = (await tx.query("SELECT * FROM pact.milestone_checks WHERE id=$1 AND milestone_id=$2 AND removed_at IS NULL FOR UPDATE", [args.checkId, milestone.id])).rows[0];
        if (!check) fail("NOT_FOUND", "That check is not on this milestone");
        if (check.text_revision !== args.textRevision) fail("VERSION_CONFLICT", "The check was reworded. Read it again before ticking it.", { text: check.text, textRevision: check.text_revision });
        await tx.query("UPDATE pact.milestone_checks SET checked_revision=$2,checked_by=$3,checked_at=CASE WHEN $2::int IS NULL THEN NULL ELSE now() END WHERE id=$1", [check.id, args.checked ? check.text_revision : null, args.checked ? String(actor.userId) : null]);
        await milestoneEvent(tx, actor, milestone, args.checked ? "milestone.check_ticked" : "milestone.check_unticked", { checkId: check.id, text: check.text, textRevision: check.text_revision });
        return readMilestone(tx, milestone.id);
    });
}

// ---------------------------------------------------------------- the agreed scope

type NewRequest = { kind: "activate" | "change" | "add_task"; proposed?: Record<string, unknown>; reason: string; taskId?: string; checkId?: string; checkRevision?: number };
async function openRequest(tx: Transaction, actor: Actor, milestone: Milestone, request: NewRequest, notify = true) {
    const row = (await tx.query(`INSERT INTO pact.milestone_requests(id,milestone_id,kind,task_id,check_id,check_revision,proposed,reason,requested_by,milestone_version,requester_sponsor)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING *`,
        [id(), milestone.id, request.kind, request.taskId ?? null, request.checkId ?? null, request.checkRevision ?? null, request.proposed ? JSON.stringify(request.proposed) : null, request.reason, actorId(actor), milestone.version, actor.userId ? String(actor.userId) : null])).rows[0];
    if (!row) fail("VALIDATION_ERROR", request.kind === "add_task" ? `That task already has an open request for ${milestone.key}.` : `${milestone.key} already has an open ${request.kind === "activate" ? "activation" : "change"} request. Wait for it, or withdraw it first.`);
    if (notify) await milestoneEvent(tx, actor, milestone, "milestone.request_opened", { requestIds: [row.id], kinds: [request.kind], count: 1, ...(request.taskId ? { taskId: request.taskId, boardId: request.proposed?.boardId } : {}) }, await activeApprovers(tx, milestone));
    return row;
}

export const activateInput = z.object({ milestoneId: milestoneRef, expectedVersion: z.number().int().positive(), reason: z.string().trim().max(2000).optional(), idempotencyKey: z.string().min(1).max(200) }).strict();
/** Ask the approvers to make a planned milestone active. Their approval covers its outcome, checks, rules and the
 *  tasks in it right now, so the request records that task set and goes stale if it changes before the last vote. */
export async function activateMilestone(actor: Actor, input: unknown) {
    const args = activateInput.parse(input);
    return transaction(async tx => { await authorize(tx, actor, true); return receipt(tx, actorId(actor), "milestones.activate", args.idempotencyKey, args, async () => {
        const milestone = await readMilestone(tx, args.milestoneId, "update");
        await requireRunner(tx, actor, milestone, "Ask to make it active");
        if (milestone.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${milestone.key} changed; reload it`, { current: await visibleMilestone(tx, actor, milestone) });
        if (milestone.status !== "planned") fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}, not planned.`);
        if (!(await activeApprovers(tx, milestone)).some(a => a !== milestone.owner_id)) fail("VALIDATION_ERROR", `Name at least one approver for ${milestone.key} besides its owner. Once active, its scope changes need every approver, so the owner cannot approve them alone.`);
        if (!milestone.checks.length) fail("VALIDATION_ERROR", `Write ${milestone.key}'s "Reached when" checks first. Every task added later must name the check it serves.`);
        const taskIds = await memberIds(tx, milestone.id);
        // Approving an activation approves every task in it, so a key must reach every board that work is on.
        await requireBoards(tx, actor, (await tx.query("SELECT DISTINCT board_id::text AS b FROM pact.tasks WHERE id=ANY($1::uuid[])", [taskIds])).rows.map(r => r.b), "Asking to make it active");
        const sinceSeq = Number((await tx.query("SELECT COALESCE(max(seq),0) AS seq FROM pact.events")).rows[0].seq);
        const request = await openRequest(tx, actor, milestone, { kind: "activate", proposed: { taskIds, snapshot: await memberSnapshot(tx, milestone.id), taskVersions: await versionsOf(tx, taskIds), sinceSeq, scopeHash: scopeHash(milestone) }, reason: args.reason ?? "" });
        return { request: projectRequest(request) };
    }); });
}
async function memberIds(tx: Transaction, milestoneId: string) {
    return (await tx.query("SELECT id FROM pact.tasks WHERE milestone_id=$1 AND NOT archived ORDER BY id", [milestoneId])).rows.map(r => r.id as string);
}
/** What approvers see as a milestone's starting scope: each open-to-view top-level task and its wording. Archiving,
 *  restoring or rewording any of them between votes changes this, and the activation goes stale. */
async function memberSnapshot(tx: Transaction, milestoneId: string) {
    const rows = (await tx.query("SELECT id,data FROM pact.tasks WHERE milestone_id=$1 AND NOT archived ORDER BY id", [milestoneId])).rows;
    return hash(rows.map(r => ({ id: r.id, shape: taskShape(r) })));
}

export const requestInput = z.object({
    boardId: z.string().uuid(), taskId: z.string().min(1).max(200), taskKey: z.string().max(100).optional(), milestoneId: milestoneRef,
    check: z.string().trim().min(1).max(100), checkRevision: z.number().int().positive().optional(), reason: z.string().trim().min(1).max(2000), idempotencyKey: z.string().min(1).max(200),
}).strict();
/** Resolve a cited check by its ID, or by its 1-based number in the milestone's list. */
function citedCheck(milestone: Milestone, check: string, revision?: number) {
    const byNumber = /^\d{1,3}$/.test(check) ? milestone.checks[Number(check) - 1] : undefined;
    const found = byNumber ?? milestone.checks.find(c => c.id === check);
    if (revision !== undefined && byNumber) fail("VALIDATION_ERROR", "With checkRevision, name the check by its id, not its number: numbers shift when checks are reordered.");
    if (found && revision !== undefined && found.text_revision !== revision) fail("VERSION_CONFLICT", `That check was reworded since you read it. It now says: ${found.text}`, { check: { id: found.id, text: found.text, textRevision: found.text_revision } });
    if (!found) fail("VALIDATION_ERROR", `Name the "Reached when" check this task serves, by its ID or its number (1 to ${milestone.checks.length}) on ${milestone.key}. Its checks are: ${milestone.checks.map((c, i) => `${i + 1}. ${c.text}`).join(" ")}`, { checks: milestone.checks.map((c, i) => ({ number: i + 1, id: c.id, text: c.text })) });
    return found;
}
/** The parts of a task the approvers judged: its wording and where it comes from. Approving after either changed
 *  would approve something nobody looked at. */
const taskShape = (task: { title?: unknown; data: { title?: unknown; description?: unknown } }) => hash({ title: task.data.title ?? null, description: task.data.description ?? null });
/** Has what a request covers changed since it was filed? An edit counts even if it was later undone: an approval
 *  given while the work read differently, or sat elsewhere, is not an approval of it as it is now.
 *  - Each covered task is pinned at the version it had when the request was filed; a later version that changed its
 *    title, description or milestone counts.
 *  - An activation also records the event sequence when it was filed; any later change to the milestone's membership
 *    counts. Placements take the milestone's lock, so every one committed after the request has a later sequence. */
async function coverageChanged(tx: Transaction, request: { kind: string; milestone_id: string; task_id?: string | null; proposed: Record<string, unknown> | null }) {
    // Work moved under the task, or out from under it, changes what approving the task would bring in.
    if (request.kind === "add_task" && request.task_id && typeof request.proposed?.childIds === "string"
        && await childrenOf(tx, request.task_id) !== request.proposed.childIds) return true;
    const versions = (request.proposed?.taskVersions ?? {}) as Record<string, number>;
    if (Object.keys(versions).length && (await tx.query(`SELECT 1 FROM pact.events e JOIN jsonb_each_text($1::jsonb) v ON v.key=e.task_id::text
        WHERE e.task_id=ANY($2::uuid[]) AND (e.data->>'version')::int>v.value::int AND (
            (e.data->'before'->>'title') IS DISTINCT FROM (e.data->'after'->>'title') OR (e.data->'before'->>'description') IS DISTINCT FROM (e.data->'after'->>'description')
            OR (e.data->'before'->>'milestoneId') IS DISTINCT FROM (e.data->'after'->>'milestoneId') OR (e.data->'before'->>'parentId') IS DISTINCT FROM (e.data->'after'->>'parentId')
            OR e.operation='milestone.placed') LIMIT 1`, [JSON.stringify(versions), Object.keys(versions)])).rowCount) return true;
    const since = request.proposed?.sinceSeq;
    if (request.kind === "activate" && typeof since === "number" && (await tx.query(`SELECT 1 FROM pact.events WHERE board_id IS NULL AND seq>$2 AND data->>'milestoneId'=$1
        AND operation IN ('milestone.task_added','milestone.task_removed','milestone.task_archived','milestone.task_restored','milestone.planned_task_archived','milestone.planned_task_restored') LIMIT 1`, [request.milestone_id, since])).rowCount) return true;
    return false;
}
/** The subtasks under a task, with their wording and whether they are archived: approving the task brings them in
 *  too, so this is pinned with the request and any difference before the last vote makes it stale. */
async function childrenOf(tx: Transaction, taskId: string) {
    const rows = (await tx.query("SELECT id,archived,data FROM pact.tasks WHERE data->>'parentId'=$1::text ORDER BY id", [taskId])).rows;
    return hash(rows.map(r => ({ id: r.id, archived: r.archived, shape: taskShape(r) })));
}
async function childIds(tx: Transaction, taskId: string) {
    return (await tx.query("SELECT id FROM pact.tasks WHERE data->>'parentId'=$1::text", [taskId])).rows.map(r => r.id as string);
}
async function versionsOf(tx: Transaction, taskIds: string[]) {
    const rows = (await tx.query("SELECT id,version FROM pact.tasks WHERE id=ANY($1::uuid[])", [taskIds])).rows;
    return Object.fromEntries(rows.map(r => [r.id, Number(r.version)]));
}
/** File a request to add a task to an active milestone, citing the check it serves. Anyone who can edit the task may
 *  file one; only the approvers decide it. A task in another active milestone leaves that one through its owner first. */
export async function fileTaskRequest(tx: Transaction, actor: Actor, task: { id: string; board_id: string; milestone_id?: string | null; data: { parentId?: string | null; milestoneId?: string | null; title?: unknown; description?: unknown } }, milestone: Milestone, check: string, reason: string, notify = true, checkRevision?: number) {
    refuseLocked(milestone);
    if (milestone.status !== "active") fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}. Only an active milestone takes scope requests; place the task on a planned milestone directly with tasks.update patch.milestoneId.`);
    if (task.data.parentId) fail("VALIDATION_ERROR", "A subtask follows its parent's milestone. Request the parent task instead.");
    const source = task.milestone_id ?? task.data.milestoneId ?? null;
    if (source && source !== milestone.id) {
        const from = await findMilestone(tx, source);
        if (guarded(from)) fail("VALIDATION_ERROR", `The task is in ${from.key}, which is ${guardedWhy(from)}. Only ${from.key}'s owner or an administrator can take it out; ask them first, then request it for ${milestone.key}.`);
    }
    const cited = citedCheck(milestone, check, checkRevision);
    return openRequest(tx, actor, milestone, { kind: "add_task", taskId: task.id, checkId: cited.id, checkRevision: cited.text_revision, reason, proposed: { boardId: task.board_id, from: source, taskShape: taskShape(task), taskVersions: await versionsOf(tx, [task.id, ...await childIds(tx, task.id)]), childIds: await childrenOf(tx, task.id) } }, notify);
}
export async function requestTask(actor: Actor, input: unknown) {
    const args = requestInput.parse(await resolveTaskReference(actor, input));
    return transaction(async tx => {
        // Current grants are checked before a stored receipt can be replayed.
        await authorize(tx, actor, true, args.boardId);
        return receipt(tx, actorId(actor), "milestones.request", args.idempotencyKey, args, async () => {
            await lockBoards(tx, [args.boardId]);
            const task = (await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2", [args.taskId, args.boardId])).rows[0];
            if (!task) fail("NOT_FOUND", "Task not found");
            const milestone = await readMilestone(tx, args.milestoneId, "share");
            if (task.milestone_id === milestone.id) fail("VALIDATION_ERROR", `${task.task_key} is already in ${milestone.key}.`);
            return { request: projectRequest(await fileTaskRequest(tx, actor, task, milestone, args.check, args.reason, true, args.checkRevision)) };
        });
    });
}

const voteItem = z.object({ requestId: z.string().uuid(), vote: z.enum(["approve", "decline"]), reason: z.string().trim().max(2000).default("") }).strict();
export const voteInput = z.object({
    requestId: z.string().uuid().optional(), vote: z.enum(["approve", "decline"]).optional(), reason: z.string().trim().max(2000).optional(),
    items: z.array(voteItem).min(1).max(100).optional(), idempotencyKey: z.string().min(1).max(200),
}).strict();
type VoteItem = z.infer<typeof voteItem>;
type VotePeek = { id: string; milestone_id: string; task_id: string | null; board_id: string | null; source: string | null };
/** Notices a batch gathers, so each person hears once per milestone and outcome, about their own requests. */
type Reason = { requestId: string; milestoneId: string; label: string; reason: string };
type Gathered = Map<string, { milestone: Pick<MilestoneRow, "id" | "key" | "title">; operation: string; recipient: string; requestIds: string[]; kinds: Set<string>; reasons: Reason[] }>;

/** The boards a scope request reaches into: its task's; for an activation every board its starting scope is on; and for
 *  an activation or a scope change every board the milestone's work, open requests and suggestions are on, since
 *  applying it can stale those. A key sees and acts on a request only when it reaches all of them. */
async function requestBoards(tx: Transaction, requestIds: string[]) {
    const rows = (await tx.query(`SELECT r.id,(SELECT array_agg(DISTINCT b) FROM (
            SELECT t.board_id::text AS b FROM pact.tasks t WHERE t.id=r.task_id
            UNION SELECT t.board_id::text FROM pact.tasks t WHERE r.kind='activate' AND t.id::text IN (SELECT jsonb_array_elements_text(COALESCE(r.proposed->'taskIds','[]'::jsonb)))
            UNION SELECT y.b FROM (${affectedBoardsSQL("r.milestone_id")}) y WHERE r.kind IN ('activate','change')) x WHERE b IS NOT NULL) AS boards
        FROM pact.milestone_requests r WHERE r.id=ANY($1::uuid[])`, [requestIds])).rows as { id: string; boards: string[] | null }[];
    return new Map(rows.map(r => [r.id, r.boards ?? []]));
}
/** Which named requests this caller may see and act on right now, read live: everything for a person, and for a key
 *  only requests whose boards it reaches. Unknown requests are absent. */
async function reachableRequests(tx: Transaction, actor: Actor, requestIds: string[]) {
    const boards = await requestBoards(tx, requestIds), readable = await readableBoards(tx, actor);
    return new Set([...boards].filter(([, b]) => b.every(x => reads(readable, x))).map(([id]) => id));
}

/**
 * Lock everything the votes in one call can touch, in the one lock order: the boards holding each request's task and,
 * for an activation or scope change, every board holding the milestone's work; then the milestones (each request's,
 * and the one its task is in now). Work may move between boards while this runs, so the set is read again under the
 * locks and the attempt retried in a savepoint, which releases the milestone locks before a new board is waited for.
 */
async function lockForVotes(tx: Transaction, requestIds: string[]): Promise<Map<string, VotePeek>> {
    const read = async () => (await tx.query(`SELECT r.id,r.milestone_id,r.task_id,t.board_id,t.milestone_id AS source FROM pact.milestone_requests r LEFT JOIN pact.tasks t ON t.id=r.task_id
        WHERE r.id=ANY($1::uuid[])`, [requestIds])).rows as VotePeek[];
    const boardsOf = async (peeks: VotePeek[]) => {
        const scoped = [...new Set(peeks.filter(p => !p.task_id).map(p => p.milestone_id))];
        const work = (await Promise.all(scoped.map(async m => (await tx.query(`SELECT DISTINCT b FROM (${affectedBoardsSQL("$1::uuid")}) x`, [m])).rows.map(r => r.b as string)))).flat();
        return [...new Set([...peeks.flatMap(p => p.board_id ? [p.board_id] : []), ...work])].sort();
    };
    for (let attempt = 0; attempt < 5; attempt++) {
        await tx.query("SAVEPOINT vote_locks");
        const peeks = await read(), boards = await boardsOf(peeks);
        await lockBoards(tx, boards);
        const milestones = [...new Set(peeks.flatMap(p => [p.milestone_id, p.source]).filter((v): v is string => !!v))];
        await lockMilestones(tx, milestones, "update");
        const now = await read();
        if ((await boardsOf(now)).every(b => boards.includes(b)) && now.every(p => !p.source || milestones.includes(p.source))) {
            await tx.query("RELEASE SAVEPOINT vote_locks");
            return new Map(now.map(p => [p.id, p]));
        }
        await tx.query("ROLLBACK TO SAVEPOINT vote_locks");
    }
    fail("DEPENDENCY_UNAVAILABLE", "The work these requests cover kept moving between boards; try again.");
}

/** Record one vote under locks already held. With gathered notices, the request's own entry records it for history
 *  and the batch tells people afterwards; without, it tells them now. */
async function castVote(tx: Transaction, actor: Actor, item: VoteItem, peek: VotePeek | undefined, reachable: Set<string>, gathered?: Gathered) {
    // A request on a board the key cannot reach is not shown to it, so it is not found rather than refused.
    if (!peek || !reachable.has(item.requestId)) fail("NOT_FOUND", "Scope request not found");
    // Checked here, per item, so one unusable reason fails only its own request.
    noNul(item.reason, "reason");
    const milestone = await readMilestone(tx, peek.milestone_id);
    const request = (await tx.query("SELECT r.*,t.task_key FROM pact.milestone_requests r LEFT JOIN pact.tasks t ON t.id=r.task_id WHERE r.id=$1 FOR UPDATE OF r", [item.requestId])).rows[0];
    if (request.state !== "open") fail("VALIDATION_ERROR", `This request is already ${request.state}.`);
    const voters = await activeApprovers(tx, milestone);
    if (!voters.includes(String(actor.userId))) fail("FORBIDDEN", `Only ${milestone.key}'s approvers vote on its scope.${actor.keyId ? " This key votes only as its sponsor, who is not one of them." : ""}`);
    const label = request.task_key ?? `${milestone.key} ${request.kind === "activate" ? "activation" : "scope change"}`;
    const tell = async (operation: string, data: Record<string, unknown>, notify: (string | null)[]) => {
        const people = [...new Set(notify.filter((r): r is string => !!r))];
        if (!gathered) return milestoneEvent(tx, actor, milestone, operation, data, people);
        await milestoneEvent(tx, actor, milestone, operation, data);
        // Each person's notice counts only their own requests, with the reasons they need to act on.
        for (const recipient of people) {
            const key = `${milestone.id}:${operation}:${recipient}`;
            const entry = gathered.get(key) ?? { milestone, operation, recipient, requestIds: [], kinds: new Set<string>(), reasons: [] };
            entry.requestIds.push(request.id); entry.kinds.add(request.kind);
            if (typeof data.reason === "string" && data.reason) entry.reasons.push({ requestId: request.id, milestoneId: milestone.id, label, reason: data.reason });
            gathered.set(key, entry);
        }
    };
    const about = { requestId: request.id, kind: request.kind, ...(request.task_id ? { taskId: request.task_id, taskKey: request.task_key, boardId: peek.board_id } : {}) };
    // Checked before any vote is recorded, so no approval is ever counted for work the approver did not see.
    if (await coverageChanged(tx, request)) {
        const why = "The work this request covers was edited or moved after it was filed, so earlier approvals were given on something else. File it again.";
        await resolve(tx, request.id, "stale", actor, why);
        await tell("milestone.request_stale", { ...about, reason: why }, [requesterOf(request), milestone.owner_id, ...voters]);
        return { state: "stale", reason: why };
    }
    if (item.vote === "decline" && !item.reason) fail("VALIDATION_ERROR", "Say why you are turning this request down");
    // A request filed before the lock waits: it can be turned down, but not approved until the milestone is unlocked.
    if (item.vote === "approve" && request.kind === "add_task") refuseLocked(milestone);
    // The vote is the sponsor's; the key and agent that recorded it are kept beside it.
    await tx.query(`INSERT INTO pact.milestone_votes(request_id,user_id,vote,reason,key_id,agent_id) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(request_id,user_id) DO UPDATE SET vote=EXCLUDED.vote,reason=EXCLUDED.reason,key_id=EXCLUDED.key_id,agent_id=EXCLUDED.agent_id,created_at=now()`, [request.id, String(actor.userId), item.vote, item.reason, actor.keyId ?? null, actor.agentId ?? null]);
    await milestoneEvent(tx, actor, milestone, "milestone.vote_recorded", { ...about, vote: item.vote, voterId: String(actor.userId) });
    const notify = [requesterOf(request), milestone.owner_id];
    if (item.vote === "decline") {
        await resolve(tx, request.id, "declined", actor, item.reason);
        await tell("milestone.request_declined", { ...about, reason: item.reason }, notify);
        return { state: "declined" };
    }
    // Votes from people no longer named, or no longer able to vote, do not count; nor are they waited for.
    const approved = new Set((await tx.query("SELECT user_id FROM pact.milestone_votes WHERE request_id=$1 AND vote='approve'", [request.id])).rows.map(r => r.user_id));
    const waiting = voters.filter(a => !approved.has(a));
    if (waiting.length) return { state: "open", waitingOn: waiting };
    const applied = await apply(tx, actor, milestone, request);
    if (applied !== true) {
        // A request that stops applying also tells the approvers who were asked.
        await resolve(tx, request.id, "stale", actor, applied);
        await tell("milestone.request_stale", { ...about, reason: applied }, [...notify, ...voters]);
        return { state: "stale", reason: applied };
    }
    await resolve(tx, request.id, "approved", actor, null);
    await tell("milestone.request_approved", about, notify);
    return { state: "approved" };
}

/** An approver approves or turns down scope requests, one (requestId, vote, reason) or up to 100 at once (items).
 *  Turning one down needs a reason and closes it. The last approval from the approvers who can vote applies the change
 *  in the same transaction. In a batch each request succeeds or fails alone, and each person gets one notice per
 *  milestone and outcome about their own requests. An agent records only its own sponsor's vote, and only on requests
 *  whose boards its key reaches. */
export async function voteRequest(actor: Actor, input: unknown) {
    const args = voteInput.parse(input);
    // A vote is a person's approval. An agent records only its own sponsor's vote; automation never votes.
    if (actor.serviceId) fail("FORBIDDEN", "Scope votes are cast by an approver, or by an agent for its own sponsor; automation does not vote.");
    const single = !args.items;
    if (single ? !args.requestId || !args.vote : args.requestId || args.vote || args.reason !== undefined) fail("VALIDATION_ERROR", "Send requestId and vote (with reason to decline) for one request, or items [{requestId, vote, reason}] for several, not both.");
    const items: VoteItem[] = args.items ?? [{ requestId: args.requestId!, vote: args.vote!, reason: args.reason ?? "" }];
    if (new Set(items.map(i => i.requestId.toLowerCase())).size !== items.length) fail("VALIDATION_ERROR", "Name each request once.");
    return transaction(async tx => {
        // Current grants are checked before a stored receipt can be replayed, and a replay shows only what they reach now.
        await authorize(tx, actor, true);
        const before = await reachableRequests(tx, actor, items.map(i => i.requestId));
        if (single && !before.has(items[0].requestId)) fail("NOT_FOUND", "Scope request not found");
        const result = await receipt(tx, actorId(actor), "milestones.vote", args.idempotencyKey, args, async () => {
            const peeks = await lockForVotes(tx, items.map(i => i.requestId));
            // Read again under the locks: work may have moved onto another board meanwhile.
            const reachable = await reachableRequests(tx, actor, items.map(i => i.requestId));
            if (single) return castVote(tx, actor, items[0], peeks.get(items[0].requestId), reachable);
            const gathered: Gathered = new Map(), results: unknown[] = [];
            for (const item of items) {
                await tx.query("SAVEPOINT vote");
                try {
                    results.push({ ok: true, requestId: item.requestId, ...await castVote(tx, actor, item, peeks.get(item.requestId), reachable, gathered) });
                    await tx.query("RELEASE SAVEPOINT vote");
                } catch (error) {
                    await tx.query("ROLLBACK TO SAVEPOINT vote");
                    results.push({ ok: false, requestId: item.requestId, error: itemFailure(error) });
                }
            }
            // One notice per person, milestone and outcome, counting that person's own requests; the outbox folds
            // notices that carry a count. Each request's reason travels with it, one entry per request.
            for (const g of gathered.values()) if (actor.keyId || g.recipient !== String(actor.userId)) await milestoneEvent(tx, actor, g.milestone, g.operation, {
                batch: true, requestIds: g.requestIds, kinds: [...g.kinds], count: g.requestIds.length, ...(g.reasons.length ? { reasons: g.reasons } : {}),
            }, [g.recipient]);
            return { results };
        });
        // Checked again after the receipt lock: a grant removed meanwhile hides the result too.
        const after = await reachableRequests(tx, actor, items.map(i => i.requestId));
        if (single) { if (!after.has(items[0].requestId)) fail("NOT_FOUND", "Scope request not found"); return result; }
        return { results: (result as { results: { requestId: string }[] }).results.map(r => before.has(r.requestId) && after.has(r.requestId) ? r : { ok: false, requestId: r.requestId, error: { code: "NOT_FOUND", message: "Scope request not found" } }) };
    });
}
/** The member a request was filed for: whoever filed it in the browser, or the sponsor of the key or agent that did. */
function requesterOf(request: { requested_by: string; requester_sponsor?: string | null }) { return request.requester_sponsor ?? requesterUser(request.requested_by); }
/** Did this caller file the request, as the member or as an agent acting for them? The member recorded at filing decides;
 *  an agent identity shared by keys of different sponsors is not enough, so a request with no recorded member belongs to
 *  nobody here and only the milestone's owner or an administrator withdraws it. */
const filedBy = (request: { requested_by: string; requester_sponsor?: string | null }, actor: Actor) => !!actor.userId && requesterOf(request) === String(actor.userId);
function requesterUser(requestedBy: string) {
    const match = /^(?:user:|key:[^:]+:)(\d+)$/.exec(requestedBy);
    return match ? match[1] : null;
}
async function resolve(tx: Transaction, requestId: string, state: string, actor: Actor, resolution: string | null) {
    await tx.query("UPDATE pact.milestone_requests SET state=$2,resolution=$3,resolved_by=$4,resolved_at=now() WHERE id=$1", [requestId, state, resolution, actorId(actor)]);
}
type StoredRequest = { kind: string; proposed: Record<string, unknown> | null; task_id: string | null; check_id: string | null; check_revision: number | null; milestone_version: number; id: string };
/** Apply an approved request, under the locks the vote took. Returns true, or why it no longer applies. */
async function apply(tx: Transaction, actor: Actor, milestone: Milestone, request: StoredRequest): Promise<true | string> {
    if (request.kind === "activate") {
        if (milestone.status !== "planned") return `${milestone.key} is no longer planned.`;
        if (request.proposed?.scopeHash ? request.proposed.scopeHash !== scopeHash(milestone) : milestone.version !== request.milestone_version) return `${milestone.key}'s outcome, rules, owner, approvers or checks changed after activation was requested.`;
        const now = await memberIds(tx, milestone.id);
        if (!(await approvedByOthers(tx, milestone.owner_id, milestone.approvers))) return `${milestone.key} has no approver besides its owner who can vote, so it cannot be made active.`;
        if (JSON.stringify(now) !== JSON.stringify((request.proposed?.taskIds as string[]) ?? []) || (request.proposed?.snapshot && request.proposed.snapshot !== await memberSnapshot(tx, milestone.id))) return `The tasks in ${milestone.key} changed after activation was requested, so the approvers did not see its starting scope. Request it again.`;
        await tx.query("UPDATE pact.milestones SET status='active',activated_at=now(),version=version+1,updated_at=now() WHERE id=$1", [milestone.id]);
        await milestoneEvent(tx, actor, milestone, "milestone.activated", { taskCount: now.length }, [milestone.owner_id, ...milestone.approvers]);
        return true;
    }
    if (request.kind === "change") {
        if (milestone.status !== "active") return `${milestone.key} is no longer active.`;
        if (request.proposed?.scopeHash ? request.proposed.scopeHash !== scopeHash(milestone) : milestone.version !== request.milestone_version) return `${milestone.key}'s scope changed after this change was requested.`;
        const { scopeHash: _, ...proposed } = request.proposed ?? {};
        void _;
        if (proposed.approvers) {
            try { await validApprovers(tx, proposed.approvers as string[], true); }
            catch (error) { if (error instanceof DomainError) return `The proposed approvers are no longer valid: ${error.message}`; throw error; }
        }
        if (!(await approvedByOthers(tx, milestone.owner_id, (proposed.approvers as string[] | undefined) ?? milestone.approvers))) return `This change would leave ${milestone.key} with no approver besides its owner.`;
        await tx.query("UPDATE pact.milestones SET outcome=COALESCE($2,outcome),belongs=COALESCE($3,belongs),excludes=COALESCE($4,excludes),version=version+1,updated_at=now() WHERE id=$1",
            [milestone.id, proposed.outcome ?? null, proposed.belongs ?? null, proposed.excludes ?? null]);
        if (proposed.approvers) await replaceApprovers(tx, milestone.id, proposed.approvers as string[]);
        if (proposed.checks) await writeChecks(tx, actor, milestone.id, proposed.checks as { id?: string; text: string }[]);
        await milestoneEvent(tx, actor, milestone, "milestone.changed", { requestId: request.id, changed: Object.keys(proposed) });
        return true;
    }
    // add_task
    if (milestone.status !== "active") return `${milestone.key} is no longer active.`;
    if (!(await approvedByOthers(tx, milestone.owner_id, milestone.approvers))) return `${milestone.key} has no approver besides its owner who can vote, so work cannot be added until an administrator names one.`;
    const check = (await tx.query("SELECT text_revision,removed_at FROM pact.milestone_checks WHERE id=$1", [request.check_id])).rows[0];
    if (!check || check.removed_at || check.text_revision !== request.check_revision) return "The check it cites was reworded or removed.";
    const task = (await tx.query("SELECT t.*,b.archived AS board_archived FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id WHERE t.id=$1 FOR UPDATE OF t", [request.task_id])).rows[0];
    if (!task || task.archived || task.board_archived) return "The task or its board is archived.";
    if (task.data.parentId) return "The task became a subtask; it follows its parent's milestone.";
    if (task.milestone_id === milestone.id) return true;
    if ((request.proposed?.from ?? null) !== (task.milestone_id ?? null)) return "The task moved to another milestone after the request was filed.";
    if (request.proposed?.taskShape && request.proposed.taskShape !== taskShape(task)) return "The task's title or description changed after the request was filed, so the approvers did not see it as it is now. File it again.";
    if (task.milestone_id) {
        const from = await findMilestone(tx, task.milestone_id);
        if (guarded(from)) return `The task is in ${from.key}, which is ${guardedWhy(from)}; its owner has to take it out first.`;
    }
    await placeTaskTx(tx, actor, task, milestone, false, { scopeRequest: request.id, requestId: request.id, checkId: request.check_id });
    return true;
}
/** Why this caller cannot take a task out of the active milestone it is in, or null. */
async function leavingRefusal(tx: Transaction, actor: Actor, task: { task_key: string; milestone_id?: string | null }, target: string): Promise<string | null> {
    if (!task.milestone_id || task.milestone_id === target) return null;
    const from = await findMilestone(tx, task.milestone_id);
    return guarded(from) && !(await runsMilestone(tx, actor, from)) ? `${task.task_key} is in ${from.key}, which is ${guardedWhy(from)}; only its owner or an administrator can take it out.` : null;
}
/** Place a task on a milestone outside an ordinary task edit: an approved request, an accepted suggestion, Triage. It is
 *  recorded in the task's history and the milestone's scope history. A quiet placement does not notify the task's
 *  assignee and followers; an approved request does, since the task changed on someone else's say-so. */
async function placeTaskTx(tx: Transaction, actor: Actor, task: { id: string; task_key: string; board_id: string; archived: boolean; data: Record<string, unknown> & { milestoneId?: string | null } }, milestone: Pick<MilestoneRow, "id" | "key" | "title">, quiet: boolean, extra: Record<string, unknown> = {}) {
    const before = task.data, after = { ...before, milestoneId: milestone.id, updatedBy: actorId(actor) };
    const updated = (await tx.query("UPDATE pact.tasks SET data=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version", [task.id, JSON.stringify(after)])).rows[0];
    if (quiet) await taskEvent(tx, actor, task.board_id, task.id, "milestone.placed", { before: { milestoneId: before.milestoneId ?? null }, after: { milestoneId: milestone.id }, version: updated.version, ...extra });
    else await taskEvent(tx, actor, task.board_id, task.id, "tasks.update", { before, after, archived: task.archived, version: updated.version, ...extra });
    await tx.query("DELETE FROM pact.milestone_suggestions WHERE task_id=$1", [task.id]);
    await milestoneEvent(tx, actor, milestone, "milestone.task_added", { taskId: task.id, taskKey: task.task_key, boardId: task.board_id, ...extra });
    if (before.milestoneId && before.milestoneId !== milestone.id) await taskLeft(tx, actor, before.milestoneId, task);
}
/** A task leaving a milestone is recorded in its scope history; an active or locked one's owner and approvers are told. */
export async function taskLeft(tx: Transaction, actor: Actor, milestoneId: string, task: { id: string; task_key: string; board_id: string }, subtask = false) {
    const from = await readMilestone(tx, milestoneId);
    // A subtask leaving is breakdown moving, not the milestone's top-level scope, so it is recorded under its own name.
    await milestoneEvent(tx, actor, from, subtask ? "milestone.subtask_removed" : "milestone.task_removed", { taskId: task.id, taskKey: task.task_key, boardId: task.board_id },
        guarded(from) ? [from.owner_id, ...from.approvers] : []);
}

export const withdrawInput = z.object({ requestId: z.string().uuid(), idempotencyKey: z.string().min(1).max(200) }).strict();
/** Whoever filed a request may withdraw it while they can still edit its task. The milestone's owner or an
 *  administrator may withdraw anyone's, signed in as a person. */
export async function withdrawRequest(actor: Actor, input: unknown) {
    const args = withdrawInput.parse(input);
    return transaction(async tx => {
        await role(tx, actor, true);
        const hiddenFrom = async () => !(await reachableRequests(tx, actor, [args.requestId])).has(args.requestId);
        // A request on a board the key cannot reach is not shown to it, before, during and after a receipt replay.
        if (await hiddenFrom()) fail("NOT_FOUND", "Scope request not found");
        const result = await receipt(tx, actorId(actor), "milestones.withdraw", args.idempotencyKey, args, async () => {
            // The vote's lock order: every board the request reaches (for an activation, all of the milestone's work), then
            // the milestones; reach is checked again under those locks, since work may have moved meanwhile.
            const peeks = await lockForVotes(tx, [args.requestId]);
            const peek = peeks.get(args.requestId);
            if (!peek || await hiddenFrom()) fail("NOT_FOUND", "Scope request not found");
            if (peek.board_id) await authorize(tx, actor, true, peek.board_id);
            const milestone = await findMilestone(tx, peek.milestone_id);
            const request = (await tx.query("SELECT * FROM pact.milestone_requests WHERE id=$1 FOR UPDATE", [args.requestId])).rows[0];
            // A request is its filer's, and a key acts as its sponsor: a member withdraws what their agent filed, and an
            // agent what its sponsor filed in the browser. The member recorded at filing decides.
            if (!filedBy(request, actor) && !(await runsMilestone(tx, actor, milestone))) fail("FORBIDDEN", `Only whoever filed a request (or an agent acting for them), or the milestone's owner or an administrator, can withdraw it.${sponsorNote(actor)}`);
            if (request.state !== "open") fail("VALIDATION_ERROR", `This request is already ${request.state}.`);
            await resolve(tx, request.id, "withdrawn", actor, null);
            const asked = await readMilestone(tx, milestone.id);
            await milestoneEvent(tx, actor, asked, "milestone.request_withdrawn", { requestId: request.id, kind: request.kind, ...(request.task_id ? { taskId: request.task_id, boardId: peek.board_id } : {}) }, await activeApprovers(tx, asked));
            return { state: "withdrawn" };
        });
        if (await hiddenFrom()) fail("NOT_FOUND", "Scope request not found");
        return result;
    });
}

// ---------------------------------------------------------------- reaching and dropping

export const reachInput = z.object({ milestoneId: milestoneRef, expectedVersion: z.number().int().positive(), exceptionsReason: cleanText(2000).pipe(z.string().min(1)).optional(), idempotencyKey: z.string().min(1).max(200) }).strict();
/** Lock the boards holding the milestone's work, then the milestone, and confirm no board joined in between. Task
 *  status changes and board definition changes take their board's lock, so readiness cannot move under the reach. */
async function lockForReach(tx: Transaction, milestoneId: string) {
    const boardsOf = async () => (await tx.query(`SELECT DISTINCT b FROM (${affectedBoardsSQL("$1::uuid")}) x`, [milestoneId])).rows.map(r => r.b as string).sort();
    for (let attempt = 0; attempt < 5; attempt++) {
        // Each attempt runs in a savepoint: if work joined from a board not yet locked, rolling back releases the
        // milestone lock before that board is waited for, so the board-then-milestone order is never reversed.
        await tx.query("SAVEPOINT reach_locks");
        const boards = await boardsOf();
        await lockBoards(tx, boards);
        const milestone = await readMilestone(tx, milestoneId, "update");
        const now = await boardsOf();
        if (now.every(b => boards.includes(b))) { await tx.query("RELEASE SAVEPOINT reach_locks"); return { milestone, boards }; }
        await tx.query("ROLLBACK TO SAVEPOINT reach_locks");
    }
    fail("DEPENDENCY_UNAVAILABLE", "The milestone's work kept moving between boards; try again.");
}
export async function reachMilestone(actor: Actor, input: unknown) {
    const args = reachInput.parse(input);
    return transaction(async tx => { await authorize(tx, actor, true); return receipt(tx, actorId(actor), "milestones.reach", args.idempotencyKey, args, async () => {
        const { milestone, boards } = await lockForReach(tx, (await findMilestone(tx, args.milestoneId)).id);
        await requireRunner(tx, actor, milestone, "Mark it reached");
        // Reaching closes work on every board the milestone holds, and readiness names it, so a key must reach them all.
        await requireBoards(tx, actor, boards, "Marking it reached");
        if (milestone.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${milestone.key} changed; reload it`, { current: await visibleMilestone(tx, actor, milestone) });
        if (isClosed(milestone)) fail("VALIDATION_ERROR", `${milestone.key} is already ${milestone.status}.`);
        // Checked again here, under the locks, so the page cannot have shown a stale answer.
        const ready = await readiness(tx, milestone);
        let exceptions: Exceptions | null = null;
        if (!ready.ready) {
            if (!args.exceptionsReason) fail("VALIDATION_ERROR", `${milestone.key} is not ready: ${ready.openTasks.length} open tasks and ${ready.noChecks ? "no \"Reached when\" checks written" : `${ready.uncheckedChecks.length} checks not ticked`}. To reach it anyway, give exceptionsReason and PACT records exactly what was left unmet.`, { openTasks: ready.openTasks.map(t => t.task_key), uncheckedChecks: ready.uncheckedChecks });
            exceptions = { reason: args.exceptionsReason, by: actorId(actor), tasks: ready.openTasks.map(t => ({ id: t.id, key: t.task_key, boardId: t.board_id })), checks: ready.uncheckedChecks.map(c => ({ id: c.id, textRevision: c.textRevision, text: c.text })) };
        }
        await tx.query("UPDATE pact.milestones SET status='reached',reached_at=now(),reached_by=$2,reached_with_exceptions=$3,locked_at=NULL,locked_by=NULL,locked_reason=NULL,version=version+1,updated_at=now() WHERE id=$1", [milestone.id, actorId(actor), exceptions ? JSON.stringify(exceptions) : null]);
        // Work left open as an exception is recorded above, then goes back to Triage for a new home.
        if (exceptions) await releaseOpenWork(tx, actor, milestone);
        await staleRequests(tx, actor, milestone.id, "true", [], "The milestone was reached.");
        await tx.query("DELETE FROM pact.milestone_suggestions WHERE milestone_id=$1", [milestone.id]);
        await milestoneEvent(tx, actor, milestone, "milestone.reached", { exceptions, from: milestone.status }, milestone.approvers);
        return readMilestone(tx, milestone.id);
    }).then(result => visibleMilestone(tx, actor, result)); });
}
/** Open top-level work in a milestone that is closing goes back to Triage: its milestone is cleared, quietly, with the
 *  move in the task's history and the milestone's scope history. Subtasks follow their parents. */
async function releaseOpenWork(tx: Transaction, actor: Actor, milestone: Pick<MilestoneRow, "id" | "key" | "title">) {
    const tasks = (await tx.query(`SELECT t.* FROM pact.tasks t WHERE t.milestone_id=$1 AND NOT t.archived AND COALESCE(${categorySQL()},'') NOT IN ('done','canceled') ORDER BY t.id FOR UPDATE OF t`, [milestone.id])).rows;
    for (const task of tasks) {
        const { milestoneId: _, ...after } = task.data; void _;
        const updated = (await tx.query("UPDATE pact.tasks SET data=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version", [task.id, JSON.stringify({ ...after, updatedBy: actorId(actor) })])).rows[0];
        await taskEvent(tx, actor, task.board_id, task.id, "milestone.released", { before: { milestoneId: milestone.id }, after: { milestoneId: null }, version: updated.version });
        await milestoneEvent(tx, actor, milestone, "milestone.task_released", { taskId: task.id, taskKey: task.task_key, boardId: task.board_id });
    }
    return tasks.length;
}
export const dropInput = z.object({ milestoneId: milestoneRef, expectedVersion: z.number().int().positive(), reason: cleanText(2000).pipe(z.string().min(1)), idempotencyKey: z.string().min(1).max(200) }).strict();
export async function dropMilestone(actor: Actor, input: unknown) {
    const args = dropInput.parse(input);
    return transaction(async tx => { await authorize(tx, actor, true); return receipt(tx, actorId(actor), "milestones.drop", args.idempotencyKey, args, async () => {
        // Boards first: dropping releases the milestone's open work back to Triage.
        const { milestone, boards } = await lockForReach(tx, (await findMilestone(tx, args.milestoneId)).id);
        await requireRunner(tx, actor, milestone, "Drop it");
        await requireBoards(tx, actor, boards, "Dropping it");
        if (milestone.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${milestone.key} changed; reload it`, { current: await visibleMilestone(tx, actor, milestone) });
        if (milestone.status === "reached" || milestone.status === "dropped") fail("VALIDATION_ERROR", `${milestone.key} is already ${milestone.status}.`);
        await tx.query("UPDATE pact.milestones SET status='dropped',dropped_at=now(),dropped_reason=$2,locked_at=NULL,locked_by=NULL,locked_reason=NULL,version=version+1,updated_at=now() WHERE id=$1", [milestone.id, args.reason]);
        await releaseOpenWork(tx, actor, milestone);
        await staleRequests(tx, actor, milestone.id, "true", [], "The milestone was dropped.");
        await tx.query("DELETE FROM pact.milestone_suggestions WHERE milestone_id=$1", [milestone.id]);
        await milestoneEvent(tx, actor, milestone, "milestone.dropped", { reason: args.reason }, milestone.approvers);
        return readMilestone(tx, milestone.id);
    }).then(result => visibleMilestone(tx, actor, result)); });
}

// ---------------------------------------------------------------- locking and archiving

export const lockInput = z.object({ milestoneId: milestoneRef, locked: z.boolean(), expectedVersion: z.number().int().positive(), reason: cleanText(500).optional(), idempotencyKey: z.string().min(1).max(200) }).strict();
/**
 * Lock a planned or active milestone so no new work joins it by any route, or unlock it. Nothing already waiting is
 * thrown away: scope requests and suggestions stay, can be turned down while it is locked, and can be approved or
 * accepted again once it is unlocked. Work already in it carries on, including breaking it into new subtasks; only the
 * owner or an administrator takes work out. Every placement holds a share lock on the milestone it joins, so once this
 * commits none is half way in.
 */
export async function lockMilestone(actor: Actor, input: unknown) {
    const args = lockInput.parse(input);
    return transaction(async tx => { await authorize(tx, actor, true); return receipt(tx, actorId(actor), "milestones.lock", args.idempotencyKey, args, async () => {
        const milestone = await readMilestone(tx, args.milestoneId, "update");
        await requireRunner(tx, actor, milestone, args.locked ? "Lock it" : "Unlock it");
        if (milestone.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${milestone.key} changed; reload it`, { current: await visibleMilestone(tx, actor, milestone) });
        if (isClosed(milestone)) fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}, so it already takes no work.`);
        if (!!milestone.locked_at === args.locked) return milestone;
        await tx.query(args.locked
            ? "UPDATE pact.milestones SET locked_at=now(),locked_by=$2,locked_reason=$3,version=version+1,updated_at=now() WHERE id=$1"
            : "UPDATE pact.milestones SET locked_at=NULL,locked_by=NULL,locked_reason=NULL,version=version+1,updated_at=now() WHERE id=$1", args.locked ? [milestone.id, actorId(actor), args.reason || null] : [milestone.id]);
        // Locking changes nothing a suggestion was judged on, so one that was current stays current once it is unlocked.
        await keepSuggestionsCurrent(tx, milestone.id, milestone.version, milestone.version + 1);
        await milestoneEvent(tx, actor, milestone, args.locked ? "milestone.locked" : "milestone.unlocked", args.reason ? { reason: args.reason } : {}, [milestone.owner_id, ...milestone.approvers]);
        return readMilestone(tx, milestone.id);
    }).then(result => visibleMilestone(tx, actor, result)); });
}

export const archiveInput = z.object({ milestoneId: milestoneRef, archived: z.boolean(), expectedVersion: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict();
/** Put a closed milestone away, or bring it back. Only where it is listed changes: its record, tasks and history stay. */
export async function archiveMilestone(actor: Actor, input: unknown) {
    const args = archiveInput.parse(input);
    return transaction(async tx => { await authorize(tx, actor, true); return receipt(tx, actorId(actor), "milestones.archive", args.idempotencyKey, args, async () => {
        const milestone = await readMilestone(tx, args.milestoneId, "update");
        await requireRunner(tx, actor, milestone, args.archived ? "Archive it" : "Bring it back");
        if (milestone.version !== args.expectedVersion) fail("VERSION_CONFLICT", `${milestone.key} changed; reload it`, { current: await visibleMilestone(tx, actor, milestone) });
        if (!isClosed(milestone)) fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}. Close it first: mark it reached, or drop it. To stop new work without closing it, lock it.`);
        if (!!milestone.archived_at === args.archived) return milestone;
        await tx.query("UPDATE pact.milestones SET archived_at=CASE WHEN $2::boolean THEN now() END,archived_by=CASE WHEN $2::boolean THEN $3::text END,version=version+1,updated_at=now() WHERE id=$1", [milestone.id, args.archived, actorId(actor)]);
        await milestoneEvent(tx, actor, milestone, args.archived ? "milestone.archived" : "milestone.unarchived");
        return readMilestone(tx, milestone.id);
    }).then(result => visibleMilestone(tx, actor, result)); });
}

// ---------------------------------------------------------------- suggestions and Triage

const suggestion = z.object({
    boardId: z.string().uuid(), taskId: taskRef, milestoneId: milestoneRef.nullable(),
    kind: z.enum(["fit", "no_fit", "clarify"]).optional(), reason: z.string().trim().min(1).max(2000), check: z.string().trim().max(100).optional(),
    checkRevision: z.number().int().positive().optional(),
}).strict();
export const suggestInput = z.object({ items: z.array(suggestion).min(1).max(500), idempotencyKey: z.string().min(1).max(200) }).strict();
/**
 * Agents say where tasks belong, with the reason, and a person decides. A fit for a planned milestone waits in Triage
 * for the owner. A fit for an active milestone is a scope request, so it must cite the check it serves. "Fits none" and
 * a clarifying question go to the triage owner. Each item succeeds or fails alone; each person gets one notice per batch.
 */
export async function suggestPlacements(actor: Actor, input: unknown) {
    const args = suggestInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor, true);
        // Current grants on every named board are checked before a stored receipt can be replayed.
        for (const boardId of [...new Set(args.items.map(item => item.boardId))]) await authorize(tx, actor, true, boardId);
        return receipt(tx, actorId(actor), "milestones.suggest", args.idempotencyKey, args, async () => {
            await lockBoards(tx, args.items.map(item => item.boardId));
            const refs = args.items.flatMap(i => i.milestoneId ? [i.milestoneId.trim()] : []);
            const named = (await tx.query("SELECT id FROM pact.milestones WHERE id::text=ANY($1::text[]) OR upper(key)=ANY($2::text[])",
                [refs.filter(r => UUID.test(r)).map(r => r.toLowerCase()), refs.map(r => r.toUpperCase())])).rows.map(r => r.id as string);
            await lockMilestones(tx, named);
            const results: unknown[] = [];
            const suggested = new Map<string, number>(), requested = new Map<string, { ids: string[]; boards: string[] }>();
            let unsorted = 0;
            for (const item of args.items) {
                await tx.query("SAVEPOINT suggestion");
                try {
                    noNul(item.reason, "reason"); noNul(item.taskId, "taskId"); if (item.check) noNul(item.check, "check");
                    const found = await findOnBoard(tx, item.boardId, item.taskId);
                    const task = (await tx.query("SELECT * FROM pact.tasks WHERE id=$1", [found.id])).rows[0];
                    if (!task) fail("NOT_FOUND", "Task not found");
                    if (task.archived) fail("VALIDATION_ERROR", `${task.task_key} is archived.`);
                    if (task.data.parentId) { const parent = (await tx.query("SELECT task_key FROM pact.tasks WHERE id=$1::uuid", [task.data.parentId])).rows[0]?.task_key ?? "its parent"; fail("VALIDATION_ERROR", `${task.task_key} is a subtask of ${parent} and follows its milestone. Suggest ${parent} instead.`, { parentKey: parent }); }
                    const kind = item.kind ?? (item.milestoneId ? "fit" : "no_fit");
                    if ((kind === "fit") !== !!item.milestoneId) fail("VALIDATION_ERROR", "A fit names its milestone; no_fit and clarify name none (milestoneId null).");
                    if (kind === "fit") {
                        const milestone = await readMilestone(tx, item.milestoneId!, "share");
                        if (milestone.status === "reached" || milestone.status === "dropped") fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}.`);
                        if (task.milestone_id === milestone.id) fail("VALIDATION_ERROR", `${task.task_key} is already in ${milestone.key}.`);
                        refuseLocked(milestone);
                        if (milestone.status === "active") {
                            if (!item.check) fail("VALIDATION_ERROR", `${milestone.key} is active, so this is a scope request and must cite the "Reached when" check the task serves (check: its number or ID).`, { checks: milestone.checks.map((c, i) => ({ number: i + 1, id: c.id, text: c.text })) });
                            const request = await fileTaskRequest(tx, actor, task, milestone, item.check, item.reason, false, item.checkRevision);
                            const group = requested.get(milestone.id) ?? { ids: [], boards: [] };
                            group.ids.push(request.id); group.boards.push(task.board_id); requested.set(milestone.id, group);
                            await tx.query("DELETE FROM pact.milestone_suggestions WHERE task_id=$1", [task.id]);
                            results.push({ ok: true, taskKey: task.task_key, outcome: "requested", requestId: request.id });
                        } else {
                            await upsertSuggestion(tx, actor, task, milestone.id, milestone.version, kind, item.reason);
                            suggested.set(milestone.id, (suggested.get(milestone.id) ?? 0) + 1);
                            results.push({ ok: true, taskKey: task.task_key, outcome: "suggested" });
                        }
                    } else {
                        await upsertSuggestion(tx, actor, task, null, null, kind, item.reason);
                        unsorted++;
                        results.push({ ok: true, taskKey: task.task_key, outcome: kind });
                    }
                    await tx.query("RELEASE SAVEPOINT suggestion");
                } catch (error) {
                    await tx.query("ROLLBACK TO SAVEPOINT suggestion");
                    results.push({ ok: false, taskId: item.taskId, error: itemFailure(error) });
                }
            }
            // One notice per milestone per batch; the outbox folds a person's notices of the same kind together.
            for (const [milestoneId, count] of suggested) { const m = await readMilestone(tx, milestoneId); await milestoneEvent(tx, actor, m, "milestone.suggested", { count }, [m.owner_id]); }
            for (const [milestoneId, group] of requested) { const m = await readMilestone(tx, milestoneId); await milestoneEvent(tx, actor, m, "milestone.request_opened", { requestIds: group.ids, kinds: ["add_task"], count: group.ids.length }, await activeApprovers(tx, m)); }
            if (unsorted) {
                const owner = (await tx.query("SELECT triage_owner_id FROM pact.milestone_settings WHERE id")).rows[0]?.triage_owner_id;
                await event(tx, actor, null, null, "milestone.triage_needed", { count: unsorted, title: "Tasks need a milestone decision", notify: owner ? [owner] : [] });
            }
            return { results };
        });
    });
}
async function upsertSuggestion(tx: Transaction, actor: Actor, task: { id: string; version: number }, milestoneId: string | null, milestoneVersion: number | null, kind: string, reason: string) {
    // Each suggestion gets a fresh id, so an action read against one can never accept its replacement.
    await tx.query(`INSERT INTO pact.milestone_suggestions(id,task_id,milestone_id,kind,reason,actor,task_version,milestone_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(task_id) DO UPDATE SET id=EXCLUDED.id,milestone_id=EXCLUDED.milestone_id,kind=EXCLUDED.kind,reason=EXCLUDED.reason,actor=EXCLUDED.actor,task_version=EXCLUDED.task_version,
        milestone_version=EXCLUDED.milestone_version,revision=pact.milestone_suggestions.revision+1,created_at=now()`, [id(), task.id, milestoneId, kind, reason, actorId(actor), task.version, milestoneVersion]);
}

/** A suggestion is stale once its task, or what its milestone asks for, has changed since the agent made it. Triage's two queues and
 *  accepting it all use this one rule. */
const staleSQL = (s: string, t: string, m: string) => `(${s}.id IS NOT NULL AND (${t}.version<>${s}.task_version OR (${s}.milestone_id IS NOT NULL AND ${m}.version IS DISTINCT FROM ${s}.milestone_version)))`;
export const triageInput = z.object({
    show: z.enum(["all", "unplaced", "suggested", "requests"]).default("all"), boardId: z.string().uuid().optional(), milestoneId: milestoneRef.optional(),
    limit: z.number().int().min(1).max(200).default(100), offset: z.number().int().min(0).default(0),
}).strict();
/** The Triage queue: open top-level tasks with no milestone, agent suggestions, and scope requests waiting on approvers.
 *  Only boards the caller reads are included, and coverage says when that is not every board. */
export async function triage(actor: Actor, input: unknown) {
    const args = triageInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor);
        const readable = await readableBoards(tx, actor);
        const boards = args.boardId ? (readable.ids === null || readable.ids.includes(args.boardId) ? [args.boardId] : []) : readable.ids;
        const milestone = args.milestoneId ? await findMilestone(tx, args.milestoneId) : undefined;
        const want = (part: string) => args.show === "all" || args.show === part;
        // With one queue shown, offset pages through it; with everything shown, it pages the unplaced tasks.
        const offsetFor = (part: string) => args.show === part || (args.show === "all" && part === "unplaced") ? args.offset : 0;
        const unplacedTotal = !milestone ? Number((await tx.query(`SELECT count(*)::int AS n FROM pact.tasks t WHERE ${unplacedSQL} AND ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[]))`, [boards])).rows[0].n) : 0;
        const suggestionsTotal = Number((await tx.query(`SELECT count(*)::int AS n FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id WHERE ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[])) AND ($2::uuid IS NULL OR s.milestone_id=$2)`, [boards, milestone?.id ?? null])).rows[0].n);
        const unplaced = want("unplaced") && !milestone ? (await tx.query(`SELECT t.id,t.task_key,t.board_id,b.name AS board_name,t.title,t.status_id,t.assignee_id,t.data->>'priorityId' AS priority_id,t.version,
            (SELECT count(*)::int FROM pact.tasks c WHERE c.data->>'parentId'=t.id::text AND NOT c.archived) AS subtask_count,
            s.id AS suggestion_id,s.milestone_id AS suggested_milestone_id,s.kind AS suggestion_kind,s.reason AS suggestion_reason,s.revision AS suggestion_revision,s.actor AS suggested_by,s.task_version AS suggested_at_version,
            ${staleSQL("s", "t", "sm")} AS suggestion_stale
            FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id LEFT JOIN pact.milestone_suggestions s ON s.task_id=t.id LEFT JOIN pact.milestones sm ON sm.id=s.milestone_id
            WHERE ${unplacedSQL} AND ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[])) ORDER BY b.name,t.task_number LIMIT $2 OFFSET $3`, [boards, args.limit, offsetFor("unplaced")])).rows : [];
        const suggestions = want("suggested") ? (await tx.query(`SELECT s.*,t.task_key,t.board_id,b.name AS board_name,t.title,t.version AS task_current_version,t.milestone_id AS current_milestone_id,m.key AS milestone_key,m.title AS milestone_title,m.version AS milestone_current_version,m.status AS milestone_status,m.locked_at IS NOT NULL AS milestone_locked,${staleSQL("s", "t", "m")} AS stale
            FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id JOIN pact.boards b ON b.id=t.board_id LEFT JOIN pact.milestones m ON m.id=s.milestone_id
            WHERE ($1::text[] IS NULL OR t.board_id::text=ANY($1::text[])) AND ($2::uuid IS NULL OR s.milestone_id=$2) ORDER BY s.created_at,s.task_id LIMIT $3 OFFSET $4`, [boards, milestone?.id ?? null, args.limit, offsetFor("suggested")])).rows
            : [];
        const ids = milestone ? [milestone.id] : (await tx.query("SELECT id FROM pact.milestones WHERE status IN ('planned','active')")).rows.map(r => r.id);
        const requestsTotal = Number((await tx.query(`SELECT count(*)::int AS n FROM pact.milestone_requests r LEFT JOIN pact.tasks t ON t.id=r.task_id WHERE r.milestone_id=ANY($1::uuid[]) AND r.state='open' AND (r.task_id IS NULL OR $2::text[] IS NULL OR t.board_id::text=ANY($2::text[]))`, [ids, boards])).rows[0].n);
        const requests = want("requests") ? await requestsFor(tx, ids, boards, ["open"], args.limit, offsetFor("requests")) : [];
        return { unplaced, unplacedTotal, suggestions, suggestionsTotal, requests, requestsTotal, ...(readable.partial ? { partial: true, coverage: "Only boards this key can read are included." } : {}) };
    });
}

/** The most items one placement or resolution call takes. Every item's board and milestone is locked once, up front,
 *  in the one lock order, and tasks are locked under their board's lock, so a big batch is still deadlock-free. */
const BATCH = 500;
type TaskRef = { taskId: string; boardId?: string };
type Found = { id: string; task_key: string; board_id: string } | { error: DomainError };
/** Find tasks named by ID or key, on any board this caller reads, so an agent need not look each one up first. A board
 *  named beside a task must be the task's own. Each reference is found or fails alone. */
async function findTasks(tx: Transaction, actor: Actor, refs: TaskRef[]): Promise<Found[]> {
    const boards = await readableBoards(tx, actor);
    const words = refs.map(r => r.taskId.trim());
    const usable = words.filter(w => !w.includes("\u0000"));
    const rows = (await tx.query(`SELECT id::text AS id,task_key,board_id::text AS board_id FROM pact.tasks WHERE id::text=ANY($1::text[]) OR upper(task_key)=ANY($2::text[])`,
        [usable.filter(w => UUID.test(w)).map(w => w.toLowerCase()), usable.map(w => w.toUpperCase())])).rows as { id: string; task_key: string; board_id: string }[];
    return refs.map((ref, i) => {
        const word = words[i];
        const row = UUID.test(word) ? rows.find(r => r.id === word.toLowerCase()) : rows.find(r => r.task_key.toUpperCase() === word.toUpperCase());
        if (!row || (ref.boardId && ref.boardId.toLowerCase() !== row.board_id) || !reads(boards, row.board_id)) return { error: new DomainError("NOT_FOUND", `No task ${word}${boards.ids ? " on a board this key reaches" : ""}. Name it by its key, such as PACT-40, or its ID.`) };
        return row;
    });
}
type ItemResult = { ok?: boolean; ref?: string; id?: string; boardId?: string; taskKey?: string; taskId?: string; outcome?: string; milestoneKey?: string; error?: { code: string; message: string; details?: unknown } };
/** Results, fresh or replayed from a receipt, show a task only while the caller reaches its board, judged by the task's
 *  and board's stable IDs recorded in the result (keys can change when a board's prefix does). An item whose board
 *  cannot be established keeps only what the caller sent and the error code, never task details. */
async function visibleResults(tx: Transaction, actor: Actor, results: ItemResult[]): Promise<ItemResult[]> {
    const readable = await readableBoards(tx, actor);
    const hidden = (r: ItemResult): ItemResult => ({ ok: false, taskId: r.ref ?? r.taskId, outcome: "skipped", error: { code: "NOT_FOUND", message: "No task by that name on a board this caller reaches." } });
    return results.map(r => {
        if (r.boardId) return reads(readable, r.boardId) ? r : hidden(r);
        if (r.ok) return hidden(r);
        return { ok: false, taskId: r.ref ?? r.taskId, outcome: r.outcome ?? "skipped", error: { code: r.error?.code ?? "NOT_FOUND", message: r.error?.code === "NOT_FOUND" ? r.error.message : "This item could not be completed." } };
    });
}

export const resolveSuggestionsInput = z.object({
    items: z.array(z.object({ taskId: taskRef, boardId: z.string().uuid().optional(), action: z.enum(["accept", "dismiss"]), suggestionId: z.string().uuid().optional(), expectedVersion: z.number().int().positive().optional() }).strict()).min(1).max(BATCH).optional(),
    milestoneId: milestoneRef.optional(), action: z.enum(["accept", "dismiss"]).optional(),
    includeStale: z.boolean().optional(),
    idempotencyKey: z.string().min(1).max(200),
}).strict();
/**
 * Accept or dismiss suggestions in bulk: name tasks (by key or ID; the task's pending suggestion is used, or the one
 * named by suggestionId, which must still be current), or name a milestone to act on every suggestion for it that the
 * caller can see. Accepting places the task the way an edit would, so a task or milestone that changed since the agent
 * looked is reported as stale rather than placed, unless includeStale says the caller checked it still fits;
 * expectedVersion then pins the task as the caller saw it. Each item succeeds or fails alone. Items are handled in board order,
 * under board, milestone, then suggestion locks taken up front, so two batches cannot wait on each other.
 */
export async function resolveSuggestions(actor: Actor, input: unknown) {
    const args = resolveSuggestionsInput.parse(input);
    requireSponsor(actor, "Accepting suggestions");
    if (!!args.items === !!args.milestoneId || (args.milestoneId ? !args.action : args.action)) fail("VALIDATION_ERROR", "Send items [{taskId, action}] to act on particular tasks, or milestoneId with action to act on every suggestion for that milestone.");
    return transaction(async tx => {
        // Current grants are checked before a stored receipt can be replayed, and a replay shows only what they reach now.
        await authorize(tx, actor, true);
        const replayable = await receipt(tx, actorId(actor), "milestones.resolve", args.idempotencyKey, args, async () => {
        // An agent may resolve suggestions, including its own: it places work exactly as its sponsor could.
        type Item = { ref: string; taskId?: string; action: "accept" | "dismiss"; suggestionId?: string; expectedVersion?: number; error?: DomainError };
        let items: Item[];
        let remaining = 0;
        if (args.milestoneId) {
            const milestone = await findMilestone(tx, args.milestoneId);
            const boards = await readableBoards(tx, actor);
            const rows = (await tx.query(`SELECT s.id,s.task_id,t.task_key FROM pact.milestone_suggestions s JOIN pact.tasks t ON t.id=s.task_id
                WHERE s.milestone_id=$1 AND ($2::text[] IS NULL OR t.board_id::text=ANY($2::text[])) ORDER BY s.created_at,s.task_id`, [milestone.id, boards.ids])).rows;
            remaining = Math.max(0, rows.length - BATCH);
            items = rows.slice(0, BATCH).map(r => ({ ref: r.task_key, taskId: r.task_id, action: args.action!, suggestionId: r.id }));
        } else {
            const found = await findTasks(tx, actor, args.items!);
            items = args.items!.map((item, i) => { const f = found[i]; return "error" in f ? { ref: item.taskId, action: item.action, error: f.error } : { ref: item.taskId, taskId: f.id, action: item.action, suggestionId: item.suggestionId, expectedVersion: item.expectedVersion }; });
            const ids = items.flatMap(i => i.taskId ? [i.taskId] : []);
            if (new Set(ids).size !== ids.length) fail("VALIDATION_ERROR", "Name each task once.");
        }
        const peek = async () => (await tx.query("SELECT t.id,t.board_id,b.key AS board_key,s.milestone_id,t.milestone_id AS current_milestone FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id LEFT JOIN pact.milestone_suggestions s ON s.task_id=t.id WHERE t.id=ANY($1::uuid[])", [items.flatMap(i => i.taskId ? [i.taskId] : [])])).rows;
        // Boards first. A suggestion is only replaced, and a task only moved, under its board's lock, so reading them again
        // now gives the milestones that matter: the suggested one and the one each task is in. Those are locked next, in
        // ID order, so neither can be activated or closed while work is placed on what was read.
        await lockBoards(tx, (await peek()).map(p => p.board_id));
        const peeks = await peek();
        const byTask = new Map(peeks.map(p => [p.id, p]));
        await lockMilestones(tx, peeks.flatMap(p => [p.milestone_id, p.current_milestone]));
        const ordered = [...items].sort((a, b) => String(byTask.get(a.taskId ?? "")?.board_key ?? "").localeCompare(String(byTask.get(b.taskId ?? "")?.board_key ?? "")) || String(a.taskId).localeCompare(String(b.taskId)));
        const results: ItemResult[] = [];
        for (const item of ordered) {
            await tx.query("SAVEPOINT resolve");
            try {
                if (item.error) throw item.error;
                const peek = byTask.get(item.taskId!);
                if (!peek) fail("NOT_FOUND", "Task not found");
                await authorize(tx, actor, true, peek.board_id);
                const s = (await tx.query("SELECT * FROM pact.milestone_suggestions WHERE task_id=$1 FOR UPDATE", [item.taskId])).rows[0];
                if (!s) fail("NOT_FOUND", "There is no pending suggestion for this task; it was resolved or never made.");
                if (item.suggestionId && s.id !== item.suggestionId) fail("VERSION_CONFLICT", "That suggestion was replaced; read Triage again.");
                const task = (await tx.query("SELECT * FROM pact.tasks WHERE id=$1 FOR UPDATE", [item.taskId])).rows[0];
                if (item.action === "dismiss" || s.kind !== "fit") {
                    await tx.query("DELETE FROM pact.milestone_suggestions WHERE task_id=$1", [s.task_id]);
                    await taskEvent(tx, actor, task.board_id, task.id, "milestone.suggestion_dismissed", { milestoneId: s.milestone_id, kind: s.kind, reason: s.reason, suggestedBy: s.actor });
                    results.push({ ok: true, ref: item.ref, id: task.id, boardId: task.board_id, taskKey: task.task_key, outcome: "dismissed" });
                } else {
                    const milestone = await readMilestone(tx, s.milestone_id);
                    refuseLocked(milestone);
                    if (milestone.status !== "planned") fail("VALIDATION_ERROR", `${milestone.key} is ${milestone.status}. ${milestone.status === "active" ? "Adding to it needs a scope request." : ""}`);
                    if (item.expectedVersion !== undefined && task.version !== item.expectedVersion) fail("VERSION_CONFLICT", `${task.task_key} changed since you read it. Check it still fits, then accept it again.`, { stale: true });
                    if (!args.includeStale && (task.version !== s.task_version || milestone.version !== s.milestone_version)) fail("VERSION_CONFLICT", `${task.task_key} or ${milestone.key} changed after the suggestion was made. Check it still fits, then accept it again with includeStale true.`, { stale: true });
                    await unplaceable(tx, { ...task, board_archived: (await tx.query("SELECT archived FROM pact.boards WHERE id=$1", [task.board_id])).rows[0]?.archived });
                    const refusal = await leavingRefusal(tx, actor, task, milestone.id);
                    if (refusal) fail("FORBIDDEN", refusal + sponsorNote(actor));
                    await placeTaskTx(tx, actor, task, milestone, true, { suggestedBy: s.actor });
                    results.push({ ok: true, ref: item.ref, id: task.id, boardId: task.board_id, taskKey: task.task_key, outcome: "placed", milestoneKey: milestone.key });
                }
                await tx.query("RELEASE SAVEPOINT resolve");
            } catch (error) {
                await tx.query("ROLLBACK TO SAVEPOINT resolve");
                const peek = item.taskId ? byTask.get(item.taskId) : undefined;
                results.push({ ok: false, ref: item.ref, taskId: item.taskId ?? item.ref, ...(peek ? { id: item.taskId, boardId: peek.board_id } : {}), outcome: "skipped", error: itemFailure(error) });
            }
        }
        return { results, ...(remaining ? { remaining, hint: `${remaining} more suggestions wait for this milestone; call again to handle them.` } : {}) };
        });
        return { ...replayable, results: await visibleResults(tx, actor, replayable.results as ItemResult[]) };
    });
}

export const placeInput = z.object({
    milestoneId: milestoneRef.nullable(),
    from: milestoneRef.nullable().optional(),
    items: z.array(z.object({ taskId: taskRef, boardId: z.string().uuid().optional(), expectedVersion: z.number().int().positive().optional(), from: milestoneRef.nullable().optional() }).strict()).min(1).max(BATCH),
    idempotencyKey: z.string().min(1).max(200),
}).strict();
async function unplaceable(tx: Transaction, task: { task_key: string; archived: boolean; board_archived?: boolean; data: { parentId?: string | null } }) {
    if (task.archived) fail("VALIDATION_ERROR", `${task.task_key} is archived.`);
    if (task.board_archived) fail("VALIDATION_ERROR", `${task.task_key}'s board is archived. Restore the board before placing its work.`);
    if (task.data.parentId) {
        const parent = (await tx.query("SELECT task_key FROM pact.tasks WHERE id=$1::uuid", [task.data.parentId])).rows[0]?.task_key ?? "its parent";
        fail("VALIDATION_ERROR", `${task.task_key} is a subtask of ${parent} and follows its milestone. Place ${parent} instead, or detach ${task.task_key} from it first (tasks.update patch.parentId null).`, { parentKey: parent, parentId: task.data.parentId });
    }
}
/**
 * Place tasks on a planned milestone, move them there from another milestone, or (milestoneId null) send them back to
 * Triage. Used by Triage, the milestone page and agents alike. A task is named by key or ID; its board is found.
 *
 * What the caller believed about each task is checked, so a placement never lands on work that moved meanwhile:
 * - with expectedVersion, the task must be exactly that version;
 * - with from (per item, or for the whole call), the task must be in that milestone (null: in Triage);
 * - with neither, placing expects the task in Triage, so work someone placed elsewhere meanwhile is skipped and named,
 *   not taken; sending back to Triage takes the task from wherever it is.
 * Each item succeeds or is skipped alone, with the reason. Only a target that cannot take work at all (an active, locked,
 * reached or dropped milestone) fails the whole call, since then no item could succeed. Moves are recorded in each
 * task's history and the milestones' scope history, without notifying each task's assignee and followers. A task
 * leaves an active milestone only through its owner or an administrator. Subtasks follow their parent.
 */
export async function placeTasks(actor: Actor, input: unknown) {
    const args = placeInput.parse(input);
    requireSponsor(actor, "Placing tasks");
    return transaction(async tx => {
        await authorize(tx, actor, true);
        const found = await findTasks(tx, actor, args.items);
        // Current grants on every board touched are checked before a stored receipt can be replayed.
        const boardIds = [...new Set(found.flatMap(f => "error" in f ? [] : [f.board_id]))];
        for (const boardId of boardIds) await authorize(tx, actor, true, boardId);
        const placed = await receipt(tx, actorId(actor), "milestones.place", args.idempotencyKey, args, async () => {
            const ids = found.flatMap(f => "error" in f ? [] : [f.id]);
            if (new Set(ids).size !== ids.length) fail("VALIDATION_ERROR", "Name each task once.");
            await lockBoards(tx, boardIds);
            const target = args.milestoneId ? await findMilestone(tx, args.milestoneId) : null;
            // Each milestone named as where work comes from is resolved once; an unknown one fails only its items.
            const named = new Map<string, string | null | DomainError>();
            for (const ref of [args.from, ...args.items.map(i => i.from)]) {
                if (ref === undefined || ref === null || named.has(ref)) continue;
                try { named.set(ref, (await findMilestone(tx, ref)).id); } catch (error) { if (!(error instanceof DomainError)) throw error; named.set(ref, error); }
            }
            const sources = (await tx.query("SELECT milestone_id FROM pact.tasks WHERE id=ANY($1::uuid[])", [ids])).rows.map(r => r.milestone_id);
            await lockMilestones(tx, [target?.id, ...sources]);
            const milestone = target ? await readMilestone(tx, target.id) : null;
            if (milestone) refuseLocked(milestone);
            if (milestone && milestone.status !== "planned") fail("VALIDATION_ERROR", milestone.status === "active"
                ? `${milestone.key} is active, so its approvers decide its scope. Ask its approvers to add work with milestones.request, citing the check each task serves.`
                : `${milestone.key} is ${milestone.status}, so no work can be added to it.`);
            const results: unknown[] = [];
            for (const [i, item] of args.items.entries()) {
                await tx.query("SAVEPOINT place");
                try {
                    const f = found[i];
                    if ("error" in f) throw f.error;
                    const task = (await tx.query("SELECT t.*,b.archived AS board_archived FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id WHERE t.id=$1 FOR UPDATE OF t", [f.id])).rows[0];
                    if (!task) fail("NOT_FOUND", "Task not found");
                    const at = task.milestone_id ?? null;
                    const ids = { ref: item.taskId, id: task.id, boardId: task.board_id, taskKey: task.task_key };
                    if (at === (milestone?.id ?? null)) { results.push({ ok: true, ...ids, outcome: "unchanged" }); await tx.query("RELEASE SAVEPOINT place"); continue; }
                    if (item.expectedVersion !== undefined && task.version !== item.expectedVersion) fail("VERSION_CONFLICT", `${task.task_key} changed since you read it (version ${task.version}, you sent ${item.expectedVersion}). Read it again and check it still fits.`, { currentVersion: task.version });
                    const fromRef = item.from !== undefined ? item.from : args.from;
                    const expected = fromRef === undefined ? (item.expectedVersion !== undefined || !milestone ? undefined : null) : fromRef === null ? null : named.get(fromRef);
                    if (expected instanceof DomainError) throw expected;
                    if (expected !== undefined && expected !== at) {
                        const where = at ? (await findMilestone(tx, at)).key : "Triage";
                        fail("VERSION_CONFLICT", `${task.task_key} is in ${where}, not ${expected ? (await findMilestone(tx, expected)).key : "Triage"}, so it was left where it is. If it should still move, send from: ${at ? `"${where}"` : "null"} or its expectedVersion.`, { currentMilestone: at ? where : null });
                    }
                    await unplaceable(tx, task);
                    const refusal = await leavingRefusal(tx, actor, task, milestone?.id ?? "");
                    if (refusal) fail("FORBIDDEN", refusal + sponsorNote(actor));
                    if (milestone) {
                        await placeTaskTx(tx, actor, task, milestone, true);
                        results.push({ ok: true, ...ids, outcome: at ? "moved" : "placed", milestoneKey: milestone.key });
                    } else {
                        await unplaceTaskTx(tx, actor, task);
                        results.push({ ok: true, ...ids, outcome: "unplaced" });
                    }
                    await tx.query("RELEASE SAVEPOINT place");
                } catch (error) {
                    await tx.query("ROLLBACK TO SAVEPOINT place");
                    const f = found[i];
                    results.push({ ok: false, ref: item.taskId, taskId: item.taskId, ...("error" in f ? {} : { id: f.id, boardId: f.board_id, taskKey: f.task_key }), outcome: "skipped", error: itemFailure(error) });
                }
            }
            return { results };
        });
        return { results: await visibleResults(tx, actor, placed.results as ItemResult[]) };
    });
}
/** Send a task back to Triage: its milestone is cleared, quietly, with the move in its history and the milestone's. */
async function unplaceTaskTx(tx: Transaction, actor: Actor, task: { id: string; task_key: string; board_id: string; milestone_id: string; data: Record<string, unknown> }) {
    const { milestoneId: _, ...rest } = task.data; void _;
    const updated = (await tx.query("UPDATE pact.tasks SET data=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version", [task.id, JSON.stringify({ ...rest, updatedBy: actorId(actor) })])).rows[0];
    await taskEvent(tx, actor, task.board_id, task.id, "milestone.placed", { before: { milestoneId: task.milestone_id }, after: { milestoneId: null }, version: updated.version });
    await taskLeft(tx, actor, task.milestone_id, task);
}

export const configureInput = z.object({ triageOwnerId: z.string().min(1).max(100).nullable(), expectedVersion: z.number().int().positive() }).strict();
export async function configureMilestones(actor: Actor, input: unknown) {
    const args = configureInput.parse(input);
    requireSponsor(actor, "Naming the triage owner");
    return transaction(async tx => {
        // An administrator's agent names the triage owner as its sponsor would: the admin gate evaluates the sponsor's
        // role, and the key needs only the task write grant every milestone change uses.
        await authorize(tx, actor, true, undefined, true, "tasks", "tasks:write");
        if (args.triageOwnerId) await eligibleOwner(tx, args.triageOwnerId);
        const row = (await tx.query("UPDATE pact.milestone_settings SET triage_owner_id=$1,version=version+1 WHERE id AND version=$2 RETURNING *", [args.triageOwnerId, args.expectedVersion])).rows[0];
        if (!row) fail("VERSION_CONFLICT", "Milestone settings changed; reload them");
        await event(tx, actor, null, null, "milestone.triage_owner_named", { triageOwnerId: row.triage_owner_id, ...delegation(actor), notify: row.triage_owner_id && row.triage_owner_id !== (actor.keyId ? null : actor.userId) ? [row.triage_owner_id] : [] });
        return { triageOwnerId: row.triage_owner_id, version: row.version };
    });
}
