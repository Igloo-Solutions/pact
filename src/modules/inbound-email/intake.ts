import { createHash } from "node:crypto";
import { z } from "zod";
import { DomainError, fail, id as newId, receipt, transaction, type Transaction } from "../db";
import { actorId, type Actor } from "../identity";
import { publicOrigin } from "../../lib/env";
import { digest } from "../pocs/archive";
import { putFile, storageReady } from "../pocs/storage";
import { attachmentLimit, attachmentType } from "../tasks/attachment-policy";
import { allowedType, recordAttachment, safeAttachmentName } from "../tasks/attachments";
import { closedStatuses } from "../tasks/blockers";
import { refreshTemplateOffer } from "../tasks/availability";
import { createTaskTx, event, type Board } from "../tasks/service";
import { authorizeIntake, readInboundEmailSettings, routeFor, senderMatches, taskPatchFor, type InboundEmailDefinition, type InboundEmailSettings, type Target } from "./config";
import { extractAddresses, originalRecipient, parseEmail, stripQuotedReply, type ParsedAttachment, type ParsedEmail } from "./parse";

/** Inbound email intake, independent of how the message arrived.
 *
 *  A transport hands over raw RFC 822 bytes. The message is stored first, under its Message-ID, so a
 *  retry or a second concurrent delivery finds the row and stops. It is then screened for mail that
 *  must not become work (bounces, auto-replies, list mail, PACT's own notifications), threaded onto the
 *  task of the message it answers, or routed by its original recipient to a board. Every message ends
 *  in a state an administrator can see: processed, ignored, unrouted, failed or dismissed. Nothing is
 *  dropped, and everything short of processed can be retried. */
export const SERVICE_ID = "inbound-email";
export const MAX_ATTEMPTS = 5;
export const MAX_ATTACHMENTS = 20;
/** How many follow-ups of follow-ups a reply to a closed task is followed through. A longer chain is
 *  not guessed at: the message fails with `thread_too_long` for an administrator. */
export const MAX_FOLLOW_UP_CHAIN = 200;
/** Days PACT keeps the raw copy of a message that did not become work (ignored, unrouted or failed and
 *  out of retries) after its last change. The row stays; the mailbox keeps the original. */
export const RAW_RETENTION_DAYS = 30;
/** Administrators get at most one alert in this many minutes; what arrives meanwhile joins the next one. */
export const ALERT_INTERVAL_MINUTES = 60;
/** The first bytes of a refused message kept to read its headers. The body itself is never stored. */
export const REFUSED_HEAD_BYTES = 512 * 1024;
const RETRY_MINUTES = [1, 5, 15, 60, 240];
const DESCRIPTION_LIMIT = 50000, COMMENT_LIMIT = 10000;
const PROCESSABLE = ["received", "failed", "unrouted"];

export type IntakeState = "received" | "processed" | "ignored" | "unrouted" | "failed" | "refused" | "dismissed";
export type IntakeResult = { id: string; state: IntakeState; reason: string | null; duplicate: boolean; taskId?: string | null; commentId?: string | null };
type StoredFile = { name: string; contentType: string; bytes: number; sha256: string; inline: boolean };
type Files = { stored: StoredFile[]; skipped: string[] };
type Row = { id: string; message_key: string; state: IntakeState; reason: string | null; raw: Buffer | null; attempts: number; task_id: string | null; comment_id: string | null };

/** A reason an administrator can act on, kept as a short code beside the message. */
class IntakeError extends Error {
    constructor(public reason: string) { super(reason); }
}
/** The intake acts as itself, under the routes an administrator saved, not with any member's account:
 *  it keeps working when the administrator who saved the routes is disabled or leaves. */
const serviceActor: Actor = { serviceId: SERVICE_ID, role: "editor", scopes: [], sectionScopes: [] };
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const bareMessageId = (value: string) => value.trim().replace(/^<|>$/g, "");

/** Mail that must never become a task: a bounce or an auto-reply answered with a notification is how a
 *  mail loop starts. Each rule is the instance's choice except PACT's own address and blocked senders.
 *  A trusted sender (a website form that marks its mail as automated) passes the automated-mail rules. */
export function screenMessage(email: ParsedEmail, definition: InboundEmailDefinition, own = ownAddresses()): string | null {
    const header = (name: string) => email.headers[name]?.join(", ").toLowerCase() ?? "";
    const sender = email.from?.address ?? "";
    // A notification PACT sent must never come back as work, whatever the instance trusts.
    if (sender && own.includes(sender)) return "own_address";
    if (sender && senderMatches(definition.blockedSenders, sender)) return "blocked_sender";
    if (definition.ignoreBounces) {
        const contentType = header("content-type");
        if (email.returnPath === "<>" || /^(mailer-daemon|postmaster)@/.test(sender) || contentType.includes("multipart/report") && contentType.includes("delivery-status") || header("x-failed-recipients")) return "bounce";
    }
    const trusted = !!sender && senderMatches(definition.trustedSenders, sender);
    // Mail from an address this instance routes is the mailbox writing to itself, unless the instance
    // says otherwise: a website form that sends as the mailbox is trusted by listing that address.
    if (sender && !trusted && definition.routes.some(entry => entry.address === sender)) return "routed_address";
    if (definition.ignoreAutoSubmitted && !trusted) {
        const auto = header("auto-submitted");
        if (auto && !/^no\b/.test(auto.trim()) || header("x-autoreply") || header("x-autorespond") || header("x-auto-reply") || /auto[_-]?reply/.test(header("precedence"))) return "auto_submitted";
    }
    if (definition.ignoreMailingLists && !trusted) {
        if (header("list-id") || header("list-unsubscribe") || /\b(bulk|list|junk)\b/.test(header("precedence"))) return "mailing_list";
    }
    return null;
}

/** The address this installation sends its own notifications from. */
export const ownAddresses = () => extractAddresses(process.env.SMTP_FROM_ADDRESS);

function fit(text: string, limit: number, note: string) {
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - note.length - 2)).trimEnd()}\n\n${note}`;
}
const senderLine = (email: ParsedEmail) => email.from ? (email.from.name ? `${email.from.name} <${email.from.address}>` : email.from.address) : "unknown sender";
const messageLink = (definition: InboundEmailDefinition, email: ParsedEmail) => definition.messageLinkTemplate && email.messageId
    ? definition.messageLinkTemplate.replaceAll("{messageId}", encodeURIComponent(bareMessageId(email.messageId))) : null;

/** The facts of the message, then the message. The description is plain text and is shown as written. */
export type FollowUp = { taskId: string; taskKey: string; boardId: string; status: string };
export const taskUrl = (task: Pick<FollowUp, "boardId" | "taskId">) => `${publicOrigin()}/tasks?${new URLSearchParams({ boardId: task.boardId, taskId: task.taskId })}`;
export function describeMessage(email: ParsedEmail, recipient: { address: string | null; source: string }, link: string | null, files: Files, followUpOf: FollowUp | null = null): string {
    const facts = [
        "Received by email.",
        ...(followUpOf ? [`Reply to ${followUpOf.taskKey}, which was ${followUpOf.status} when this arrived: ${taskUrl(followUpOf)}`] : []),
        `From: ${senderLine(email)}`,
        ...(email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
        `To: ${recipient.address ?? "unknown recipient"}${recipient.address && !["To", "none"].includes(recipient.source) ? ` (${recipient.source})` : ""}`,
        ...(email.sentAt ? [`Sent: ${email.sentAt}`] : []),
        `Message-ID: ${email.messageId ?? "none"}`,
        ...(link ? [`Original message: ${link}`] : []),
        ...(email.authentication ? [`Sender check by the receiving mail server: ${email.authentication}`] : []),
        ...(files.skipped.length ? [`Attachments not stored: ${files.skipped.join("; ")}`] : []),
    ].join("\n");
    const body = email.text || "(The message has no text.)";
    return fit(`${facts}\n\n${body}`, DESCRIPTION_LIMIT, "[The message is longer than a task description holds. The rest is in the original message.]");
}

const INLINE_EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
export type SelectedFile = { name: string; contentType: string; bytes: Buffer; sha256: string; inline: boolean };

/** Which of a message's files to keep, under the task attachment rules. Attached files come first, then
 *  images pasted into the body (a screenshot is often the whole report), so a signature logo never takes
 *  the place of a real attachment. An inline image without a name is named by its position and type, and
 *  the same inline image twice in one message is kept once. Anything refused is named, never fatal. */
export function selectFiles(attachments: ParsedAttachment[]): { accepted: SelectedFile[]; skipped: string[] } {
    const accepted: SelectedFile[] = [], skipped: string[] = [], seenInline = new Set<string>();
    const ordered = [...attachments.filter(file => !file.inline), ...attachments.filter(file => file.inline)];
    let attachedCount = 0, inlineCount = 0;
    for (const file of ordered) {
        const position = file.inline ? ++inlineCount : ++attachedCount;
        const extension = INLINE_EXTENSIONS[attachmentType(file.contentType, "")];
        const fallback = file.inline ? `inline-image-${position}${extension ? `.${extension}` : ""}` : `attachment-${position}`;
        const name = safeAttachmentName(file.name ?? fallback).slice(0, 200), type = attachmentType(file.contentType, name);
        const refuse = (why: string) => skipped.push(`${name} (${why})`);
        if (!allowedType(type)) refuse(`${type || "unknown type"} is not an accepted file type`);
        else if (!file.bytes.length) refuse("empty");
        else if (file.bytes.length > attachmentLimit(type)) refuse(`${Math.ceil(file.bytes.length / 1048576)} MiB is over the attachment limit`);
        else {
            const hash = digest(file.bytes);
            if (file.inline && seenInline.has(hash)) continue;
            if (accepted.length >= MAX_ATTACHMENTS) { refuse(`more than ${MAX_ATTACHMENTS} attachments`); continue; }
            if (file.inline) seenInline.add(hash);
            accepted.push({ name, contentType: type, bytes: file.bytes, sha256: hash, inline: file.inline });
        }
    }
    return { accepted, skipped };
}

/** Put the files the attachment policy accepts into the object store, before any database transaction:
 *  objects are content-addressed, so a retry stores nothing twice and an abandoned message leaves only
 *  bytes nothing points to. Anything refused is named for the task; it never fails the message. */
async function storeFiles(email: ParsedEmail): Promise<Files> {
    const { accepted, skipped } = selectFiles(email.attachments), stored: StoredFile[] = [];
    if (!storageReady()) return { stored, skipped: [...skipped, ...accepted.map(file => `${file.name} (file storage is not configured)`)] };
    for (const file of accepted) {
        await putFile(file.sha256, file.bytes, attachmentLimit(file.contentType));
        stored.push({ name: file.name, contentType: file.contentType, bytes: file.bytes.length, sha256: file.sha256, inline: file.inline });
    }
    return { stored, skipped };
}

type Recipient = { address: string | null; source: string };
type Decision =
    | { kind: "ignored"; reason: string }
    | { kind: "unrouted"; recipient: Recipient }
    | { kind: "comment"; actor: Actor; board: Board; taskId: string; recipient: Recipient }
    | { kind: "task"; actor: Actor; board: Board; target: Target; recipient: Recipient; followUpOf: FollowUp | null };
type ThreadTask = { id: string; task_key: string; board_id: string; archived: boolean; status_id: string };

/** Where a message goes. A reply joins the nearest task in its thread that is still open. A reply whose
 *  thread holds only closed (Done or Canceled) tasks joins the open task an earlier late reply started,
 *  or else becomes a new task on its route that points back to the closed one, so it is seen as new work
 *  rather than added quietly to finished work. Every board involved is locked, in one order, before
 *  any task's status is read, so a status cannot change between the decision and the delivery. */
async function decide(tx: Transaction, row: Row, settings: InboundEmailSettings, email: ParsedEmail, force: boolean): Promise<Decision> {
    const { definition } = settings;
    if (!force) {
        const reason = screenMessage(email, definition);
        if (reason) return { kind: "ignored", reason };
        const sender = email.from?.address;
        if (sender && !senderMatches(definition.trustedSenders, sender)) {
            const recent = (await tx.query("SELECT count(*)::int AS n FROM pact.inbound_emails WHERE sender_address=$1 AND id<>$2 AND received_at>now()-interval '1 hour' AND state IN ('received','processed','unrouted','failed')", [sender, row.id])).rows[0].n;
            if (recent >= definition.maxPerSenderPerHour) return { kind: "ignored", reason: "sender_rate_limit" };
        }
    }
    const actor = serviceActor;
    const recipient = originalRecipient(email, definition.recipientHeaders, address => !!routeFor({ ...definition, fallback: null }, address));
    const route = routeFor(definition, recipient.address);
    const thread = definition.threadReplies && email.referenceKeys.length
        ? (await tx.query("SELECT message_key,task_id FROM pact.inbound_emails WHERE message_key=ANY($1::text[]) AND id<>$2 AND task_id IS NOT NULL", [email.referenceKeys, row.id])).rows as { message_key: string; task_id: string }[] : [];
    const referenced = [...new Set(thread.map(entry => entry.task_id))];
    // Replies are taken one at a time from here to delivery, so two replies to the same closed task
    // cannot both find no follow-up and each start one. This precedes the board locks below.
    if (referenced.length) await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.inbound_email.threads',0))");
    // Each referenced task's chain of follow-ups: the latest follow-up of the task, then of that one, and so on.
    const chains = referenced.length ? (await tx.query(`WITH RECURSIVE chain(root,task_id,depth,path) AS (
            SELECT r,r,0,ARRAY[r] FROM unnest($1::uuid[]) r
            UNION ALL
            SELECT c.root,f.task_id,c.depth+1,c.path||f.task_id FROM chain c CROSS JOIN LATERAL (SELECT e.task_id FROM pact.inbound_emails e
                WHERE e.follow_up_of=c.task_id AND e.state='processed' AND e.task_id IS NOT NULL ORDER BY e.processed_at DESC,e.id LIMIT 1) f
            WHERE c.depth<$2 AND NOT f.task_id=ANY(c.path))
        SELECT root::text AS root,task_id::text AS task_id,depth FROM chain ORDER BY root,depth`, [referenced, MAX_FOLLOW_UP_CHAIN + 1])).rows as { root: string; task_id: string; depth: number }[] : [];
    const taskIds = [...new Set([...referenced, ...chains.map(entry => entry.task_id)])];
    const located = taskIds.length ? (await tx.query("SELECT DISTINCT board_id::text AS board_id FROM pact.tasks WHERE id=ANY($1::uuid[])", [taskIds])).rows.map((entry: { board_id: string }) => entry.board_id) : [];
    const boardIds = [...new Set([...located, ...(route ? [route.target.boardId] : [])])].sort();
    // The board lock precedes every other lock on its tasks, matching schema changes and schedules.
    const boards: Board[] = boardIds.length ? (await tx.query("SELECT * FROM pact.boards WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE", [boardIds])).rows : [];
    const tasks: ThreadTask[] = taskIds.length ? (await tx.query("SELECT id,task_key,board_id::text AS board_id,archived,data->>'statusId' AS status_id FROM pact.tasks WHERE id=ANY($1::uuid[])", [taskIds])).rows : [];
    const boardOf = (boardId: string) => boards.find(entry => entry.id === boardId);
    const available = (task: ThreadTask | undefined): task is ThreadTask => !!task && !task.archived && !!boardOf(task.board_id) && !boardOf(task.board_id)!.archived;
    const open = (task: ThreadTask) => !closedStatuses(boardOf(task.board_id)!.definition).includes(task.status_id);
    const nearest = email.referenceKeys.map(key => thread.find(entry => entry.message_key === key)).map(entry => entry && tasks.find(task => task.id === entry.task_id)).filter(available);
    let followUpOf: FollowUp | null = null;
    if (nearest.length) {
        const reply = nearest.find(open);
        if (reply) return { kind: "comment", actor, board: boardOf(reply.board_id)!, taskId: reply.id, recipient };
        // Every task in the thread is closed. The conversation continues on the newest open follow-up of
        // the nearest one, or else a new follow-up points at the newest closed task in that chain.
        const followed = chains.filter(entry => entry.root === nearest[0].id);
        // One step past the limit was read only to learn whether the chain goes on; if it does, nothing is guessed.
        if (followed.some(entry => entry.depth > MAX_FOLLOW_UP_CHAIN)) throw new IntakeError("thread_too_long");
        const chain = followed.map(entry => tasks.find(task => task.id === entry.task_id)).filter(available);
        const later = [...chain].reverse().find(open);
        if (later) return { kind: "comment", actor, board: boardOf(later.board_id)!, taskId: later.id, recipient };
        const closed = chain[chain.length - 1] ?? nearest[0];
        const status = boardOf(closed.board_id)!.definition.statuses.find(entry => entry.id === closed.status_id)?.label ?? closed.status_id;
        followUpOf = { taskId: closed.id, taskKey: closed.task_key, boardId: closed.board_id, status };
    }
    if (!route) return { kind: "unrouted", recipient };
    const board = boardOf(route.target.boardId);
    if (!board || board.archived) throw new IntakeError("board_unavailable");
    return { kind: "task", actor, board, target: route.target, recipient, followUpOf };
}

async function lockRow(tx: Transaction, rowId: string): Promise<Row | undefined> {
    return (await tx.query("SELECT id,message_key,state,reason,raw,attempts,task_id,comment_id FROM pact.inbound_emails WHERE id=$1 FOR UPDATE", [rowId])).rows[0];
}
const resultOf = (row: Pick<Row, "id" | "state" | "reason" | "task_id" | "comment_id">, duplicate = false): IntakeResult => ({ id: row.id, state: row.state, reason: row.reason, duplicate, taskId: row.task_id, commentId: row.comment_id });

async function settle(tx: Transaction, row: Row, decision: Extract<Decision, { kind: "ignored" | "unrouted" }>): Promise<IntakeResult> {
    const state = decision.kind, reason = decision.kind === "ignored" ? decision.reason : "no_route";
    const recipient = decision.kind === "unrouted" ? decision.recipient : null;
    await tx.query("UPDATE pact.inbound_emails SET state=$2,reason=$3,original_recipient=COALESCE($4,original_recipient),recipient_source=COALESCE($5,recipient_source),updated_at=now() WHERE id=$1", [row.id, state, reason, recipient?.address ?? null, recipient?.source ?? null]);
    return { id: row.id, state, reason, duplicate: false, taskId: null, commentId: null };
}

/** Create the task or the comment. Runs under the message row lock and an idempotency receipt keyed by
 *  the Message-ID, so the work happens once however many deliveries, retries or workers reach it. */
async function deliver(tx: Transaction, row: Row, settings: InboundEmailSettings, email: ParsedEmail, decision: Extract<Decision, { kind: "task" | "comment" }>, files: Files): Promise<IntakeResult> {
    const { actor, board, recipient } = decision;
    const done = await receipt(tx, actorId(actor), "inbound_email.deliver", sha256(row.message_key), { messageKey: row.message_key }, async () => {
        let offerNotice: string | undefined;
        let taskId: string, commentId: string | null = null, taskKey: string | null = null, noticeId: string | null = null;
        if (decision.kind === "comment") {
            taskId = decision.taskId;
            const notes = files.skipped.length ? `\nAttachments not stored: ${files.skipped.join("; ")}` : "";
            const body = fit(`Email reply from ${senderLine(email)}${email.messageId ? `\nMessage-ID: ${email.messageId}` : ""}${notes}\n\n${stripQuotedReply(email.text) || "(The message has no text.)"}`, COMMENT_LIMIT, "[The reply is longer than a comment holds. The rest is in the original message.]");
            // Text from outside the project never mentions anyone: no handle in it is resolved or notified.
            const comment = (await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,mentions) VALUES($1,$2,$3,$4,'[]') RETURNING *", [newId(), taskId, actorId(actor), body])).rows[0];
            commentId = comment.id;
            await event(tx, actor, board.id, taskId, "tasks.comment", { before: null, after: comment, reason: null, mentions: [], source: SERVICE_ID });
        } else {
            const link = messageLink(settings.definition, email), { followUpOf } = decision;
            const patch = taskPatchFor(board, decision.target,
                { senderAddress: email.from?.address, replyAddress: email.replyTo ?? email.from?.address, senderName: email.from?.name, originalRecipient: recipient.address, subject: email.subject, messageId: email.messageId },
                { title: (email.subject || "(no subject)").slice(0, 300), description: describeMessage(email, recipient, link, files, followUpOf),
                    externalLinks: [
                        ...(link && link.length <= 2000 ? [{ provider: "other" as const, url: link, externalId: `email:${sha256(row.message_key).slice(0, 40)}` }] : []),
                        ...(followUpOf ? [{ provider: "other" as const, url: taskUrl(followUpOf), externalId: `follow-up-of:${followUpOf.taskKey}` }] : []),
                    ] });
            offerNotice = await refreshTemplateOffer(tx, patch);
            const created = await createTaskTx(tx, actor, board, patch);
            taskId = created.id; taskKey = created.task_key;
            if (followUpOf) {
                // The people on the closed task hear of the reply there, the usual way for a comment, and
                // the comment says where the conversation went. It quotes nothing from the email.
                const body = `Email reply from ${senderLine(email)} arrived after this task was ${followUpOf.status}. It is now ${created.task_key}: ${taskUrl({ boardId: board.id, taskId })}`;
                const notice = (await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,mentions) VALUES($1,$2,$3,$4,'[]') RETURNING *", [newId(), followUpOf.taskId, actorId(actor), body.slice(0, COMMENT_LIMIT)])).rows[0];
                noticeId = notice.id;
                await event(tx, actor, followUpOf.boardId, followUpOf.taskId, "tasks.comment", { before: null, after: notice, reason: null, mentions: [], source: SERVICE_ID });
            }
        }
        // A reply usually carries the images of the message it quotes again, and a signature logo comes
        // with every message: an inline image the task already has is not attached a second time.
        const present = decision.kind === "comment" && files.stored.some(file => file.inline)
            ? new Set((await tx.query("SELECT sha256 FROM pact.attachments WHERE task_id=$1", [taskId])).rows.map((entry: { sha256: string }) => entry.sha256)) : new Set<string>();
        let recorded = 0;
        for (const { inline, ...file } of files.stored) {
            if (inline && present.has(file.sha256)) continue;
            await recordAttachment(tx, actor, { boardId: board.id, taskId, commentId, ...file });
            recorded++;
        }
        const followUpOf = decision.kind === "task" && decision.followUpOf ? { taskId: decision.followUpOf.taskId, taskKey: decision.followUpOf.taskKey, status: decision.followUpOf.status, noticeCommentId: noticeId } : null;
        return { kind: decision.kind, taskId, commentId, ...(offerNotice ? { offerNotice } : {}), ...(taskKey ? { taskKey } : {}), ...(followUpOf ? { followUpOf } : {}), attachments: { stored: recorded, skipped: files.skipped } };
    });
    await tx.query(`UPDATE pact.inbound_emails SET state='processed',reason=$9,board_id=$2,task_id=$3,comment_id=$4,outcome=$5,raw=NULL,original_recipient=$6,recipient_source=$7,follow_up_of=$8,processed_at=now(),updated_at=now() WHERE id=$1`,
        [row.id, board.id, done.taskId, done.commentId, JSON.stringify(done), recipient.address, recipient.source, done.followUpOf?.taskId ?? null, done.offerNotice ?? null]);
    return { id: row.id, state: "processed", reason: null, duplicate: false, taskId: done.taskId, commentId: done.commentId };
}

function failureReason(error: unknown): string {
    if (error instanceof IntakeError) return error.reason;
    if (error instanceof DomainError) return `${error.code}: ${error.message}`.slice(0, 300);
    if (error instanceof z.ZodError) return "VALIDATION_ERROR: the message does not fit the configured task settings";
    return "unexpected";
}

/** Process one stored message. `force` is an administrator accepting a message the screening ignored. */
export async function processMessage(rowId: string, force = false): Promise<IntakeResult | null> {
    const processable = force ? [...PROCESSABLE, "ignored"] : PROCESSABLE;
    try {
        // First pass: settle what needs no files (ignored, unrouted), or learn that a task or comment follows.
        const first = await transaction(async (tx): Promise<{ result: IntakeResult } | { email: ParsedEmail } | null> => {
            const row = await lockRow(tx, rowId);
            if (!row) return null;
            if (!processable.includes(row.state)) return { result: resultOf(row) };
            if (!row.raw) throw new IntakeError("raw_expired");
            const settings = await readInboundEmailSettings(tx);
            if (!settings.enabled) return { result: resultOf(row) };
            const email = await parseEmail(row.raw);
            const decision = await decide(tx, row, settings, email, force);
            if (decision.kind === "ignored" || decision.kind === "unrouted") return { result: await settle(tx, row, decision) };
            return { email };
        });
        if (!first) return null;
        if ("result" in first) return first.result;
        const files = await storeFiles(first.email);
        return await transaction(async tx => {
            const row = await lockRow(tx, rowId);
            if (!row) return null;
            if (!processable.includes(row.state) || !row.raw) return resultOf(row);
            const settings = await readInboundEmailSettings(tx);
            if (!settings.enabled) return resultOf(row);
            const decision = await decide(tx, row, settings, first.email, force);
            if (decision.kind === "ignored" || decision.kind === "unrouted") return settle(tx, row, decision);
            return deliver(tx, row, settings, first.email, decision, files);
        });
    } catch (error) {
        const reason = failureReason(error);
        // The reason is a code or PACT's own wording. Message content and addresses never reach the log.
        if (reason === "unexpected") console.error(JSON.stringify({ event: "inbound_email.failed", id: rowId, category: error && typeof error === "object" && "code" in error && typeof error.code === "string" ? "database" : "unexpected" }));
        const failed = (await transaction(tx => tx.query(`UPDATE pact.inbound_emails SET state='failed',reason=$2,attempts=attempts+1,
            available_at=now()+make_interval(mins=>($3::int[])[LEAST(attempts+1,cardinality($3::int[]))]),updated_at=now()
            WHERE id=$1 AND state=ANY($4::text[]) RETURNING id,state,reason,task_id,comment_id`, [rowId, reason, RETRY_MINUTES, processable]))).rows[0];
        if (!failed) return null;
        return resultOf(failed);
    }
}

/** Accept one raw message from any transport. Storing it is the acknowledgement: once this returns, the
 *  message is in PACT's queue and the transport need not send it again, though sending it again is harmless. */
export async function receiveMessage(raw: Buffer, transport: string): Promise<IntakeResult> {
    if (!raw.length) fail("VALIDATION_ERROR", "The message is empty");
    const hash = sha256(raw);
    let email: ParsedEmail | null = null;
    try { email = await parseEmail(raw); } catch { email = null; }
    const messageKey = email?.messageKey ?? `sha256:${hash}`;
    const stored = await transaction(async tx => {
        const settings = await readInboundEmailSettings(tx);
        if (!settings.enabled) fail("DEPENDENCY_UNAVAILABLE", "Email intake is switched off for this workspace");
        const recipient = email ? originalRecipient(email, settings.definition.recipientHeaders, address => !!routeFor({ ...settings.definition, fallback: null }, address)) : { address: null, source: "none" };
        const inserted = (await tx.query(`INSERT INTO pact.inbound_emails(id,message_key,message_id,transport,state,reason,attempts,available_at,sender_address,sender_name,original_recipient,recipient_source,subject,reference_keys,sent_at,raw,raw_bytes,raw_sha256)
            VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '2 minutes',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT(message_key) DO NOTHING RETURNING id`,
            [newId(), messageKey, email?.messageId ?? null, transport, email ? "received" : "failed", email ? null : "unparseable", email ? 0 : MAX_ATTEMPTS, email?.from?.address ?? null, email?.from?.name || null,
                recipient.address, recipient.source, email?.subject.slice(0, 500) ?? null, JSON.stringify(email?.referenceKeys ?? []), email?.sentAt ?? null, raw, raw.length, hash])).rows[0];
        if (inserted) return { id: inserted.id as string, existing: null };
        // The same Message-ID again: a forwarder retry, a second transport, or a concurrent delivery that lost the race.
        const existing = (await tx.query("UPDATE pact.inbound_emails SET duplicates=duplicates+1 WHERE message_key=$1 RETURNING id,state,reason,task_id,comment_id", [messageKey])).rows[0];
        // A message once refused as too large that now arrives whole (the limit was raised and it was sent
        // again) takes over its row, so it is processed rather than acknowledged as already known.
        if (existing.state === "refused" && email) {
            await tx.query(`UPDATE pact.inbound_emails SET state='received',reason=NULL,attempts=0,available_at=now()+interval '2 minutes',raw=$2,raw_bytes=$3,raw_sha256=$4,
                sender_address=$5,sender_name=$6,original_recipient=$7,recipient_source=$8,subject=$9,reference_keys=$10,sent_at=$11,alerted_at=NULL,updated_at=now() WHERE id=$1`,
                [existing.id, raw, raw.length, hash, email.from?.address ?? null, email.from?.name || null, recipient.address, recipient.source, email.subject.slice(0, 500), JSON.stringify(email.referenceKeys), email.sentAt]);
            return { id: existing.id as string, existing: null };
        }
        return { id: existing.id as string, existing };
    });
    if (stored.existing) return resultOf(stored.existing, true);
    if (!email) return { id: stored.id, state: "failed", reason: "unparseable", duplicate: false };
    return await processMessage(stored.id) ?? { id: stored.id, state: "received", reason: null, duplicate: false };
}

/** Record a message the transport verified as coming from the forwarder but refused (it is larger than
 *  this installation accepts), so an administrator sees it and is alerted. Only the first bytes are read,
 *  for the headers; the body is never stored. The forwarder labels the message as rejected in the mailbox. */
export async function recordRefusal(head: Buffer, bytes: number, sha256Hex: string, transport: string, reason: "too_large"): Promise<IntakeResult> {
    const split = [head.indexOf("\r\n\r\n"), head.indexOf("\n\n")].filter(at => at >= 0);
    const headers = split.length ? head.subarray(0, Math.min(...split)) : head.subarray(0, Math.max(0, head.lastIndexOf("\n")));
    let email: ParsedEmail | null = null;
    try { email = await parseEmail(Buffer.concat([headers, Buffer.from("\r\n\r\n")])); } catch { email = null; }
    const messageKey = email?.messageId ? email.messageKey : `sha256:${sha256Hex}`;
    return transaction(async tx => {
        const settings = await readInboundEmailSettings(tx);
        if (!settings.enabled) fail("DEPENDENCY_UNAVAILABLE", "Email intake is switched off for this workspace");
        const recipient = email ? originalRecipient(email, settings.definition.recipientHeaders, address => !!routeFor({ ...settings.definition, fallback: null }, address)) : { address: null, source: "none" };
        const inserted = (await tx.query(`INSERT INTO pact.inbound_emails(id,message_key,message_id,transport,state,reason,attempts,sender_address,sender_name,original_recipient,recipient_source,subject,reference_keys,sent_at,raw,raw_bytes,raw_sha256)
            VALUES($1,$2,$3,$4,'refused',$5,0,$6,$7,$8,$9,$10,$11,$12,NULL,$13,$14) ON CONFLICT(message_key) DO NOTHING RETURNING id,state,reason,task_id,comment_id`,
            [newId(), messageKey, email?.messageId ?? null, transport, reason, email?.from?.address ?? null, email?.from?.name || null, recipient.address, recipient.source,
                email?.subject.slice(0, 500) ?? null, JSON.stringify(email?.referenceKeys ?? []), email?.sentAt ?? null, bytes, sha256Hex])).rows[0];
        if (inserted) return resultOf(inserted);
        const existing = (await tx.query("UPDATE pact.inbound_emails SET duplicates=duplicates+1 WHERE message_key=$1 RETURNING id,state,reason,task_id,comment_id", [messageKey])).rows[0];
        return resultOf(existing, true);
    });
}

/** Mail an administrator should look at: it has no route, was refused, keeps failing, or a sender went
 *  over the hourly limit. Other screened mail (auto-replies, lists, bounces) is expected and not alerted. */
const NEEDS_ALERT = `alerted_at IS NULL AND (state IN ('unrouted','refused') OR state='failed' AND attempts>=2 OR state='ignored' AND reason='sender_rate_limit')`;
const ALERT_LABELS: Record<string, [string, string]> = { unrouted: ["with no route", "with no route"], refused: ["refused as too large", "refused as too large"], failed: ["failing to become a task", "failing to become tasks"], rate: ["over a sender's hourly limit", "over a sender's hourly limit"] };

/** One in-app alert to every active administrator for mail that needs attention, at most once an hour.
 *  Each message is alerted once; what arrives while an alert is recent waits for the next one. The alert
 *  carries counts only, never an address, subject or body. */
export async function alertAdministrators(): Promise<number> {
    return transaction(async tx => {
        const settings = (await tx.query("SELECT COALESCE(last_alert_at>now()-make_interval(mins=>$1),false) AS recent FROM pact.inbound_email_settings WHERE id FOR UPDATE", [ALERT_INTERVAL_MINUTES])).rows[0];
        if (!settings || settings.recent) return 0;
        const rows = (await tx.query(`UPDATE pact.inbound_emails SET alerted_at=now() WHERE id IN (SELECT id FROM pact.inbound_emails WHERE ${NEEDS_ALERT} ORDER BY received_at,id LIMIT 1000) RETURNING state`)).rows as { state: string }[];
        if (!rows.length) return 0;
        const counts: Record<string, number> = {};
        for (const { state } of rows) { const kind = state === "ignored" ? "rate" : state; counts[kind] = (counts[kind] ?? 0) + 1; }
        const preview = Object.entries(ALERT_LABELS).filter(([kind]) => counts[kind]).map(([kind, [one, many]]) => `${counts[kind]} ${counts[kind] === 1 ? one : many}`).join(", ");
        const title = `${rows.length} email${rows.length === 1 ? " needs" : "s need"} attention on the Email intake page`;
        await event(tx, serviceActor, null, null, "inbound_email.attention", { title, preview: `${preview[0].toUpperCase()}${preview.slice(1)}.`, messages: rows.length, counts });
        await tx.query("UPDATE pact.inbound_email_settings SET last_alert_at=now() WHERE id");
        return rows.length;
    });
}

/** Worker pass: retry what failed and finish what a stopped process left as received, with backoff and
 *  a ceiling on attempts; clear raw copies PACT no longer needs; alert administrators to mail that needs
 *  attention. Needs no transport credential. */
export async function processInboundEmails(limit = 25) {
    if (process.env.PACT_JOBS_ENABLED !== "true") return { disabled: true };
    const due = (await transaction(tx => tx.query("SELECT id FROM pact.inbound_emails WHERE state IN ('received','failed') AND available_at<=now() AND attempts<$1 AND raw IS NOT NULL ORDER BY received_at,id LIMIT $2", [MAX_ATTEMPTS, limit]))).rows;
    let processed = 0, failed = 0;
    for (const row of due) {
        const result = await processMessage(row.id);
        if (result?.state === "processed") processed++; else if (result?.state === "failed") failed++;
    }
    // A failed message still inside its retries is kept whatever its age; one that is out of them, like
    // ignored and unrouted mail, keeps its raw copy for the retention period after its last change.
    const expired = await transaction(tx => tx.query(`UPDATE pact.inbound_emails SET raw=NULL,updated_at=now() WHERE id IN (SELECT id FROM pact.inbound_emails
        WHERE state IN ('ignored','unrouted','failed') AND NOT (state='failed' AND attempts<$2) AND raw IS NOT NULL AND updated_at<now()-make_interval(days=>$1) ORDER BY updated_at LIMIT 100)`, [RAW_RETENTION_DAYS, MAX_ATTEMPTS]));
    const alerted = await alertAdministrators();
    return { due: due.length, processed, failed, expired: expired.rowCount ?? 0, alerted };
}

export const listInboundEmailsInput = z.object({ state: z.enum(["received", "processed", "ignored", "unrouted", "failed", "refused", "dismissed"]).optional(), attention: z.boolean().default(false), search: z.string().trim().max(200).optional(), limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) }).strict();
const escapeLike = (value: string) => value.replace(/[\\%_]/g, match => `\\${match}`);
/** The intake queue for an administrator or an agent with email:manage: what arrived and what became of it,
 *  optionally narrowed to a sender, recipient or subject containing `search`. Never the message body. */
export async function listInboundEmails(actor: Actor, input: unknown) {
    const args = listInboundEmailsInput.parse(input ?? {});
    return transaction(async tx => {
        await authorizeIntake(tx, actor, false);
        const states = args.state ? [args.state] : args.attention ? ["received", "ignored", "unrouted", "failed", "refused"] : ["received", "processed", "ignored", "unrouted", "failed", "refused", "dismissed"];
        const needle = args.search ? `%${escapeLike(args.search)}%` : null;
        const rows = (await tx.query(`SELECT e.id,e.state,e.reason,e.transport,e.attempts,e.duplicates,e.sender_address AS "senderAddress",e.sender_name AS "senderName",e.original_recipient AS "originalRecipient",
            e.recipient_source AS "recipientSource",e.subject,e.message_id AS "messageId",e.raw_bytes AS "bytes",(e.raw IS NOT NULL) AS "retryable",e.board_id AS "boardId",e.task_id AS "taskId",e.comment_id AS "commentId",
            t.task_key AS "taskKey",b.name AS "boardName",e.received_at AS "receivedAt",e.processed_at AS "processedAt"
            FROM pact.inbound_emails e LEFT JOIN pact.tasks t ON t.id=e.task_id LEFT JOIN pact.boards b ON b.id=e.board_id
            WHERE e.state=ANY($1::text[]) AND ($4::text IS NULL OR e.sender_address ILIKE $4 OR e.sender_name ILIKE $4 OR e.original_recipient ILIKE $4 OR e.subject ILIKE $4)
            ORDER BY e.received_at DESC,e.id LIMIT $2 OFFSET $3`, [states, args.limit + 1, args.offset, needle])).rows;
        return { data: rows.slice(0, args.limit), nextOffset: rows.length > args.limit ? args.offset + args.limit : null };
    });
}

export const resolveInboundEmailInput = z.object({ id: z.string().uuid(), action: z.enum(["retry", "accept", "dismiss"]) }).strict();
/** An administrator's, or an email:manage agent's, answer to a message that did not become work: retry it (after
 *  fixing a route or a board), accept one the screening ignored, or dismiss it. Dismissing clears PACT's copy; the
 *  mailbox keeps its own. */
export async function resolveInboundEmail(actor: Actor, input: unknown) {
    const args = resolveInboundEmailInput.parse(input);
    await transaction(async tx => {
        await authorizeIntake(tx, actor, true);
        const row = await lockRow(tx, args.id);
        if (!row) fail("NOT_FOUND", "Message not found");
        const allowed = args.action === "accept" ? ["ignored"] : args.action === "retry" ? PROCESSABLE : [...PROCESSABLE, "ignored", "refused"];
        if (!allowed.includes(row.state)) fail("VALIDATION_ERROR", `A ${row.state} message cannot be ${args.action === "dismiss" ? "dismissed" : args.action === "accept" ? "accepted" : "retried"}`);
        if (args.action !== "dismiss" && !row.raw) fail("VALIDATION_ERROR", "PACT no longer holds this message. Handle it from the mailbox.");
        if (args.action === "dismiss") await tx.query("UPDATE pact.inbound_emails SET state='dismissed',raw=NULL,updated_at=now() WHERE id=$1", [row.id]);
        else await tx.query("UPDATE pact.inbound_emails SET attempts=0,available_at=now(),updated_at=now() WHERE id=$1", [row.id]);
        await event(tx, actor, null, null, "inbound_email.resolve", { id: row.id, action: args.action, from: row.state });
    });
    if (args.action === "dismiss") return { id: args.id, state: "dismissed", reason: null, duplicate: false };
    const result = await processMessage(args.id, args.action === "accept");
    if (!result) fail("NOT_FOUND", "Message not found");
    return result;
}
