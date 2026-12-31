import { z } from "zod";
import { fail, id, receipt, transaction, type Transaction } from "../db";
import { actorId, actorRecipient, activeAssignee, assigneeRecipient, isAgentReference, type Actor } from "../identity";
import { delegation } from "../milestones/service";
import { mentionAudience, resolveHandles } from "../handles";
import { reviewStatement, type ReviewRecord } from "../../lib/review-statement";
import type { Definition } from "./contracts";
import { parseMentions } from "./mentions";
import { resolveAssignee } from "./references";
import { applyOffer, callerRefs, isEligible, offerLabel, offerNames, type OfferName } from "./availability";
import { event, getBoard, validateTask, type Board, type Task } from "./service";
import { reconcileTaskStatus, releaseTasksBlockedBy } from "./unblock";

/**
 * Deciding a review. A task is in review while its status is in the board's `review` category, whatever the board calls
 * it. Approving closes it as done; requesting changes sends it back, with a reason, to whoever was building it.
 *
 * A decision always belongs to the caller: the signed-in member, or the sponsor of the key that carried it. A key has its
 * sponsor's rights and no others, so it can never record another person's decision. When the review is with someone else,
 * the caller has to say that they are stepping in, and the record keeps both names.
 */
const target = { boardId: z.string().uuid(), taskId: z.string().uuid(), expectedVersion: z.number().int().positive(), inPlaceOfReviewer: z.boolean().default(false).describe("Required as true when the review is with someone other than you (or your key's sponsor). The decision is recorded as yours, in their place; it is never recorded as theirs"), idempotencyKey: z.string().min(1).max(200) };
export const approveInput = z.object({ ...target, note: z.string().trim().min(1).max(9000).optional().describe("Optional comment posted with the approval") }).strict();
export const requestChangesInput = z.object({
    ...target, reason: z.string().trim().min(1).max(9000).describe("What has to change. Posted as a comment"),
    assigneeId: z.string().trim().min(1).max(200).optional().describe("Who gets the task back: a member number, agent ID or handle. Omit it to return the task to whoever held it before this review"),
}).strict();

/** The first status of a category that new work may enter, in the board's own order. */
const firstStatus = (definition: Definition, category: Definition["statuses"][number]["category"]) => definition.statuses.find(s => s.category === category && !s.retired)?.id;
const inReview = (definition: Definition, statusId: unknown) => definition.statuses.some(s => s.id === statusId && s.category === "review");

/** Is the review with this caller? An unassigned review without an offer is anyone's. A review with an agent is also its sponsor's. */
async function reviewIsTheirs(tx: Transaction, actor: Actor, task: Task) {
    const { assigneeId, availableTo } = task.data;
    if (!assigneeId) return !availableTo?.length || isEligible(await callerRefs(tx, actor), availableTo);
    if ( assigneeId === actor.userId || assigneeId === actor.agentId) return true;
    if (!isAgentReference(assigneeId)) return false;
    return !!(await tx.query("SELECT 1 FROM pact.agents WHERE id=$1 AND sponsor_user_id::text=$2", [assigneeId, actor.userId])).rowCount;
}

/**
 * Who was building the task: its last assignee from before the current review began who is not reviewing it now. The
 * answer comes from the task's own history, so it survives any number of reassignments during the review. Work that was
 * moved to review by its assignee, who kept it, goes back to that assignee. A builder who passes on the reviewer's answer
 * gets the work back; only when the review is with nobody is whoever decides it the reviewer.
 */
export async function builderBeforeReview(tx: Transaction, board: Pick<Board, "definition">, task: Pick<Task, "id" | "data">, decidedBy?: string): Promise<string | null> {
    const moves = (await tx.query(`SELECT actor,data->'before'->>'statusId' AS from_status,data->'after'->>'statusId' AS to_status,data->'before'->>'assigneeId' AS held_by
        FROM pact.events WHERE task_id=$1 AND jsonb_typeof(data->'after')='object' AND data->'after' ? 'statusId'
        AND (data->'before'->>'statusId' IS DISTINCT FROM data->'after'->>'statusId' OR data->'before'->>'assigneeId' IS DISTINCT FROM data->'after'->>'assigneeId')
        ORDER BY seq DESC NULLS LAST,created_at DESC`, [task.id])).rows as { actor: string; from_status: string | null; to_status: string; held_by: string | null }[];
    const began = moves.findIndex(m => inReview(board.definition, m.to_status) && !inReview(board.definition, m.from_status));
    if (began < 0) return null;
    const reviewer = task.data.assigneeId ?? null, reviewing = reviewer ?? decidedBy, entry = moves[began];
    if (reviewer && entry.held_by === reviewer && reviewer !== decidedBy && actorRecipient(entry.actor) === assigneeRecipient(reviewer)) return reviewer;
    // Only holders from outside a review count, so an earlier round's reviewer is never mistaken for the builder.
    return moves.slice(began).find(m => m.held_by && m.held_by !== reviewing && !inReview(board.definition, m.from_status))?.held_by ?? null;
}
const isActive = async (tx: Transaction, assigneeId: string) => { try { await activeAssignee(tx, assigneeId); return true; } catch { return false; } };

/** Readable names for the members and agents a decision mentions. */
async function names(tx: Transaction, ids: (string | null | undefined)[]) {
    const wanted = ids.filter((v): v is string => !!v);
    const people = (await tx.query("SELECT id::text AS id,COALESCE(NULLIF(btrim(display_name),''),'@'||handle,split_part(email,'@',1)) AS name FROM users WHERE id::text=ANY($1::text[])", [wanted])).rows;
    const agents = (await tx.query("SELECT id::text AS id,'@'||handle AS name FROM pact.agents WHERE id::text=ANY($1::text[])", [wanted])).rows;
    const found = new Map<string, string>([...people, ...agents].map(r => [r.id, r.name]));
    for (const team of await offerNames(tx, wanted.filter(id => id.startsWith("team:")))) found.set(team.ref, "the " + team.name + " team");
    return (value: string) => found.get(value) ?? "a former member";
}
/** The decision in words, with the names its people have now. */
export const reviewLine = async (tx: Transaction, review: ReviewRecord) => reviewStatement(review, await names(tx, [review.byUserId, review.inPlaceOf, review.relayedBy?.agentId, ...review.inPlaceOfOffer ?? []]));

export type ReviewState = {
    /** True while the task is in a review status. */
    open: boolean;
    /** Who the review is with, and whether that is the caller. */
    withId: string | null; yours: boolean; availableTo: OfferName[];
    /** Who a request for changes would return the task to, when history names someone who can still take it. */
    returnsTo: string | null;
    /** The last recorded decision, whichever round it belongs to. */
    last: (ReviewRecord & { statement: string; at: string }) | null;
};
/** What tasks.get says about a task's review. */
export async function reviewState(tx: Transaction, actor: Actor, board: Board, task: Task): Promise<ReviewState> {
    const open = !task.archived && inReview(board.definition, task.data.statusId);
    const builder = open ? await builderBeforeReview(tx, board, task, actor.userId) : null;
    const row = (await tx.query("SELECT data->'review' AS review,created_at FROM pact.events WHERE task_id=$1 AND operation='tasks.update' AND data ? 'review' ORDER BY seq DESC NULLS LAST LIMIT 1", [task.id])).rows[0] as { review: ReviewRecord; created_at: Date } | undefined;
    return {
        open, withId: open ? task.data.assigneeId ?? null : null, yours: open && await reviewIsTheirs(tx, actor, task),
        availableTo: await offerNames(tx, task.data.availableTo),
        returnsTo: builder && await isActive(tx, builder) ? builder : null,
        last: row ? { ...row.review, statement: await reviewLine(tx, row.review), at: new Date(row.created_at).toISOString() } : null,
    };
}

type Decision = { boardId: string; taskId: string; expectedVersion: number; inPlaceOfReviewer: boolean; idempotencyKey: string };
async function decide(actor: Actor, operation: "tasks.approve" | "tasks.request_changes", args: Decision, body: string | undefined, writtenAssignee?: string) {
    return transaction(async tx => {
        const board = await getBoard(tx, actor, args.boardId, true);
        return receipt(tx, actorId(actor), operation, args.idempotencyKey, args, async () => {
            const task: Task = (await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2 FOR UPDATE", [args.taskId, board.id])).rows[0];
            if (!task) fail("NOT_FOUND", "Task not found");
            if (task.version !== args.expectedVersion) fail("VERSION_CONFLICT", "Task changed; reload before deciding the review", { current: task });
            if (task.archived) fail("VALIDATION_ERROR", `${task.task_key} is archived. Restore it before deciding its review`);
            const statuses = board.definition.statuses;
            if (!inReview(board.definition, task.data.statusId)) {
                const review = statuses.filter(s => s.category === "review" && !s.retired).map(s => s.label);
                fail("VALIDATION_ERROR", `${task.task_key} is not in review. Its status is ${statuses.find(s => s.id === task.data.statusId)?.label ?? task.data.statusId}${review.length ? `; a review can be decided in ${review.join(" or ")}` : ""}`, { statusId: task.data.statusId });
            }
            const reviewer = task.data.assigneeId ?? null, theirs = await reviewIsTheirs(tx, actor, task);
            if (!theirs && !args.inPlaceOfReviewer) {
                if (!reviewer) fail("FORBIDDEN", "This review is available to " + await offerLabel(tx, task.data.availableTo) + ". Send inPlaceOfReviewer true to decide in their place. The decision is recorded as yours.", { availableTo: task.data.availableTo, needs: "inPlaceOfReviewer" });
                const name = await names(tx, [reviewer, actor.userId]);
                fail("FORBIDDEN", actor.keyId
                    ? `This review is with ${name(reviewer!)}, and your key acts only for ${name(actor.userId!)}. It cannot record ${name(reviewer!)}'s decision; they decide in PACT or through their own agent. If ${name(actor.userId!)} told you to decide it in their place, send inPlaceOfReviewer true and the decision is recorded as ${name(actor.userId!)}'s.`
                    : `This review is with ${name(reviewer!)}. Send inPlaceOfReviewer true to decide it in their place; the decision is recorded as yours.`, { reviewerId: reviewer, needs: "inPlaceOfReviewer" });
            }
            const approved = operation === "tasks.approve", category = approved ? "done" : "active", statusId = firstStatus(board.definition, category);
            if (!statusId) fail("VALIDATION_ERROR", `This board has no status in the ${category} category to move the task to. An administrator can add one in the board's settings`);
            let assigneeId = reviewer ?? (task.data.availableTo?.length ? actor.agentId ?? actor.userId! : null);
            if (!approved) {
                if (writtenAssignee) { assigneeId = await resolveAssignee(tx, writtenAssignee); await activeAssignee(tx, assigneeId); }
                else {
                    const builder = await builderBeforeReview(tx, board, task, actor.userId);
                    if (!builder || !(await isActive(tx, builder))) fail("VALIDATION_ERROR", builder
                        ? `${(await names(tx, [builder]))(builder)} held ${task.task_key} before this review and is no longer active. Say who should get it back with assigneeId`
                        : `The history of ${task.task_key} does not say who held it before this review. Say who should get it back with assigneeId`, { field: "assigneeId", needs: "assigneeId" });
                    assigneeId = builder;
                }
            }
            const commentId = body ? id() : null;
            const review: ReviewRecord = {
                outcome: approved ? "approved" : "changes_requested", byUserId: actor.userId!,
                relayedBy: actor.keyId ? { keyId: actor.keyId, agentId: actor.agentId ?? null } : null,
                ...(theirs ? {} : reviewer ? { inPlaceOf: reviewer } : { inPlaceOfOffer: task.data.availableTo! }), ...(approved ? {} : { returnedTo: assigneeId }), ...(commentId ? { commentId } : {}),
            };
            const statement = await reviewLine(tx, review);
            const data = { ...task.data, statusId, assigneeId, completedAt: approved ? new Date().toISOString() : null, updatedBy: actorId(actor) };
            applyOffer(board.definition, data, { statusId, assigneeId }, task.data);
            await validateTask(tx, board, data, task.data, task.id);
            await reconcileTaskStatus(tx, board.definition, task.id, data, task.data);
            if (commentId) {
                // The comment opens with the decision, so the conversation says who decided even where events are not shown.
                // The names in that opening are stored as mentions without being announced, so editing the comment later announces nobody
                // it already names. It announces only the people it mentions: everyone else hears about the decision itself, once.
                const told = new Set([assigneeRecipient(assigneeId ?? ""), ...(reviewer ? [assigneeRecipient(reviewer)] : [])]);
                const mentioned = async (text: string) => (await resolveHandles(tx, parseMentions(text))).filter(r => !r.disabled).map(r => r.recipient);
                const mentions = await mentioned(body!), written = `**${statement}**\n\n${body}`;
                const comment = (await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,mentions) VALUES($1,$2,$3,$4,$5) RETURNING *", [commentId, task.id, actorId(actor), written, JSON.stringify(await mentioned(written))])).rows[0];
                await event(tx, actor, board.id, task.id, "tasks.comment", { before: null, after: comment, reason: null, ...await mentionAudience(tx, mentions, undefined, told), reviewComment: true, ...delegation(actor) });
            }
            const result: Task = (await tx.query("UPDATE pact.tasks SET data=$1,version=version+1,updated_at=now() WHERE id=$2 RETURNING *", [JSON.stringify(data), task.id])).rows[0];
            await event(tx, actor, board.id, task.id, "tasks.update", { before: task.data, after: data, archived: false, version: result.version, review, ...(body ? { reviewNote: body } : {}), ...delegation(actor) });
            await releaseTasksBlockedBy(tx, actor, board, task.id);
            return { ...result, review: { ...review, statement } };
        });
    });
}
export async function approveTask(actor: Actor, input: unknown) {
    const args = approveInput.parse(input);
    return decide(actor, "tasks.approve", args, args.note);
}
export async function requestChanges(actor: Actor, input: unknown) {
    const args = requestChangesInput.parse(input);
    return decide(actor, "tasks.request_changes", args, args.reason, args.assigneeId);
}
