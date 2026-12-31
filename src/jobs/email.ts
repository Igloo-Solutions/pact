import { offerSummary } from "../modules/notifications/contracts";
import { database, transaction } from "../modules/db";
import { publicOrigin } from "../lib/env";
import { emailConfigured, openEmailTransport, fromAddress, type EmailTransport } from "../lib/email";
import { renderEmail, type EmailContent } from "../lib/email-template";
import { findGlobal } from "../modules/site-globals/repository";
import { readEmailPreferences, type EmailCategory } from "../modules/notifications/preferences";
import { operationLabel } from "../lib/labels";
import { milestoneTriageHref, notificationSummary, type Notification } from "../modules/notifications/contracts";

export const maxEmailAttempts = 5;
/** A notification this old is not worth an email: the worker was down, and the person has moved on. */
const STALE_HOURS = 24;
type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> };

type Claimed = { id: string; notification_id: string; user_id: string; category: EmailCategory; attempts: number };
export type ComposedEmail = { to: string; subject: string; html: string; text: string; settingsUrl: string };

const REASONS: Record<EmailCategory, string> = {
    offered: "a task was made available to you",
    assigned: "a task was assigned to you",
    mentioned: "someone mentioned you",
    comments: "you are assigned to or follow this task",
    updates: "you are assigned to or follow this task",
    decisions: "a decision needs you",
    digest: "you have tasks due or scheduled for review",
};

/** A person or agent named by an audit actor string, in words. */
async function actorName(client: Queryable, actor: unknown): Promise<string> {
    const value = typeof actor === "string" ? actor : "";
    const userId = value.startsWith("user:") ? value.slice(5) : value.startsWith("key:") ? value.slice(value.lastIndexOf(":") + 1) : null;
    if (userId) {
        const user = (await client.query("SELECT display_name,email FROM users WHERE id::text=$1", [userId])).rows[0];
        return user?.display_name || user?.email || "Someone";
    }
    if (value.startsWith("agent:")) {
        const agent = (await client.query("SELECT name,handle FROM pact.agents WHERE id::text=$1", [value.slice(6)])).rows[0];
        return agent ? `${agent.name} (@${agent.handle})` : "An agent";
    }
    if (value.startsWith("service:schedule")) return "A recurring schedule";
    if (value === "service:inbound-email") return "Email intake";
    return "Someone";
}

const label = (options: { id: string; label: string }[] | undefined, value: unknown) => options?.find(option => option.id === value)?.label ?? (typeof value === "string" ? value : "");
const formatDay = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`)) : "";

/** Build the email for one notification, or null when there is nothing left to say (the task is gone). */
export async function composeEmail(client: Queryable, notification: { id: string; user_id: string; task_id: string | null; event_id: string; data: Record<string, any> }, category: EmailCategory): Promise<ComposedEmail | null> {
    const user = (await client.query("SELECT email,display_name FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)", [notification.user_id])).rows[0];
    if (!user?.email) return null;
    const origin = publicOrigin();
    const siteName = String((await findGlobal("site-settings", client as never)).siteName || "PACT");
    const settingsUrl = `${origin}/account/email`;
    const data = notification.data;
    const event = notification.event_id === notification.id ? null : (await client.query("SELECT actor,operation,data FROM pact.events WHERE id=$1", [notification.event_id])).rows[0];
    const who = await actorName(client, event?.actor ?? data.actor);
    const base = { siteName, origin, reason: REASONS[category], settingsUrl };
    let content: EmailContent, subject: string;

    if (data.operation === "daily-digest") {
        const board = (await client.query("SELECT id,name,definition FROM pact.boards WHERE id=$1", [data.boardId])).rows[0];
        if (!board) return null;
        const terminal = board.definition.statuses.filter((s: { category?: string }) => ["done", "canceled"].includes(s.category ?? "")).map((s: { id: string }) => s.id);
        const tasks = (await client.query(`SELECT id,task_key,title,due_date,data->>'reviewOn' AS review_on FROM pact.tasks
            WHERE board_id=$1 AND assignee_id=$2 AND NOT archived AND NOT(status_id=ANY($3::text[])) AND (due_date<=$4 OR data->>'reviewOn'<=$4)
            ORDER BY due_date NULLS LAST,task_key LIMIT 20`, [board.id, notification.user_id, terminal, data.localDate])).rows;
        if (!tasks.length) return null;
        const count = tasks.length;
        subject = `${count} ${count === 1 ? "task is" : "tasks are"} due or scheduled for review on ${board.name}`;
        content = { ...base, preview: `Your ${board.name} tasks for ${formatDay(data.localDate)}.`, eyebrow: `${board.name} · ${formatDay(data.localDate)}`, heading: subject,
            intro: "These tasks have a due date or review date of today or earlier.",
            items: tasks.map((task: any) => ({ label: task.task_key, title: task.title, url: `${origin}/tasks?boardId=${board.id}&taskId=${task.id}`,
                note: [task.due_date ? `Due ${formatDay(String(task.due_date instanceof Date ? task.due_date.toISOString().slice(0, 10) : task.due_date))}` : "", task.review_on ? `Review ${formatDay(task.review_on)}` : ""].filter(Boolean).join(" · ") || undefined })),
            button: { label: "Open the board", url: `${origin}/tasks?boardId=${board.id}` } };
        return { to: user.email, subject, ...renderEmail(content), settingsUrl };
    }

    if (!notification.task_id && String(data.operation).startsWith("milestone.")) {
        // Milestone notices are short: what happened and a link. Scope requests wait on the reader's approval.
        const key = String(data.milestoneKey ?? "Milestone"), title = String(data.title ?? key), n = Number(data.count ?? 1);
        const triage = milestoneTriageHref(data);
        const url = triage ? origin + triage : data.milestoneId ? `${origin}/milestones?id=${encodeURIComponent(String(data.milestoneId))}` : `${origin}/milestones/triage`;
        const request = data.operation === "milestone.request_opened";
        // Anything other than a request for the reader's approval says what happened, in the same words as the inbox, and why.
        const happened = notificationSummary({ id: notification.id, task_id: null, category: "updates", created_at: "", read_at: null, archived_at: null, actorName: who, data: data as Notification["data"] });
        subject = request ? `${key}: ${n === 1 ? "a scope request needs" : `${n} scope requests need`} your approval` : happened;
        content = { ...base, preview: subject, eyebrow: key, heading: title,
            intro: request ? (Array.isArray(data.kinds) && data.kinds.length > 1
                    ? `There are ${n} scope requests waiting on your approval: ${data.kinds.map((k: string) => k === "add_task" ? "work to add" : k === "activate" ? "making a milestone active" : "changes to checks, rules or approvers").join(", ")}.`
                    : Array.isArray(data.kinds) && data.kinds.length && !data.kinds.includes("add_task")
                    ? `${who} asked to ${data.kinds.includes("activate") ? `make ${key} active, after which its approvers decide its scope` : `change ${key}'s checks, rules or approvers`}. Every approver has to agree.`
                    : `${who} asked to add work to ${key}, which is active. Every approver has to agree before it is added.`) : `${happened}.${typeof data.why === "string" && data.why ? ` Reason: ${data.why}` : ""}`,
            button: { label: request ? "Review the requests" : triage ? "Open Triage" : "Open the milestone", url } };
        return { to: user.email, subject, ...renderEmail(content), settingsUrl };
    }
    if (!notification.task_id) {
        const url = `${origin}/decisions?id=${encodeURIComponent(String(data.proposalId ?? ""))}`;
        const key = String(data.decisionKey ?? "Decision"), title = String(data.title ?? key);
        if (data.operation === "decision.review") {
            subject = `Your decision is needed: ${title}`;
            content = { ...base, preview: `${who} named you as a decider on ${key}.`, eyebrow: key, heading: title,
                intro: `${who} named you as a decider. The document changes once every decider agrees.`, quote: event?.data?.rationale ? { text: String(event.data.rationale), by: "Why this change" } : undefined,
                button: { label: "Review the decision", url } };
        } else if (data.operation === "decision.objected") {
            subject = `Objection to ${key}: ${title}`;
            content = { ...base, preview: `${who} objected to a decision you own.`, eyebrow: key, heading: title,
                intro: `${who} objected to this decision. As its owner, you can revise the wording so the deciders can agree.`,
                quote: event?.data?.objection ? { text: String(event.data.objection), by: who } : undefined, button: { label: "Open the decision", url } };
        } else {
            subject = `A draft decision needs deciders: ${title}`;
            content = { ...base, preview: `${who} drafted ${key}.`, eyebrow: key, heading: title,
                intro: `${who} drafted this decision. Name its deciders to put it up for agreement.`, button: { label: "Name the deciders", url } };
        }
        return { to: user.email, subject, ...renderEmail(content), settingsUrl };
    }

    const task = (await client.query("SELECT t.id,t.task_key,t.title,t.board_id,t.data,t.status_id,t.due_date,b.name AS board_name,b.definition FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id WHERE t.id=$1", [notification.task_id])).rows[0];
    if (!task) return null;
    const url = `${origin}/tasks?boardId=${task.board_id}&taskId=${task.id}`;
    const eyebrow = `${task.task_key} · ${task.board_name}`;
    const facts = [
        { label: "Status", value: label(task.definition.statuses, task.status_id) },
        { label: "Priority", value: label(task.definition.priorities, task.data.priorityId) },
        ...(task.data.dueDate ? [{ label: "Due", value: formatDay(task.data.dueDate) }] : []),
    ].filter(fact => fact.value);
    const comment = event?.operation === "tasks.comment" && event.data?.after && !event.data.after.deleted ? String(event.data.after.body ?? "") : "";
    const button = { label: "Open the task", url };
    if (data.review && (category === "assigned" || category === "updates")) {
        const statement = String(data.review.statement), changes = data.review.outcome === "changes_requested", note = typeof event?.data?.reviewNote === "string" ? event.data.reviewNote : "";
        subject = `${changes ? "Changes requested on" : "Approved:"} ${task.task_key}${changes ? ":" : ""} ${task.title}`;
        content = { ...base, preview: note.slice(0, 140) || `${statement}.`, eyebrow, heading: task.title, intro: `${statement}.`, facts, quote: note ? { text: note, by: changes ? "What has to change" : "Note" } : undefined, button };
        return { to: user.email, subject, ...renderEmail(content), settingsUrl };
    }
    switch (category) {
        case "mentioned":
            subject = `${who} mentioned you on ${task.task_key}: ${task.title}`;
            content = { ...base, preview: comment.slice(0, 140) || `${who} mentioned you.`, eyebrow, heading: task.title, intro: `${who} mentioned you${comment ? " in a comment" : ""}.`, quote: comment ? { text: comment, by: who } : undefined, button };
            break;
        case "comments":
            subject = `New comment on ${task.task_key}: ${task.title}`;
            content = { ...base, preview: comment.slice(0, 140) || `${who} commented.`, eyebrow, heading: task.title, intro: `${who} commented on a task you are assigned to or follow.`, quote: comment ? { text: comment, by: who } : undefined, button };
            break;
        case "offered": {
            const intro = offerSummary(who, data);
            subject = task.task_key + " available to you: " + task.title;
            content = { ...base, preview: intro, eyebrow, heading: task.title, intro, facts, button };
            break;
        }
        case "assigned": {
            const created = event?.operation === "tasks.create";
            subject = `${task.task_key} assigned to you: ${task.title}`;
            const description = typeof task.data.description === "string" ? task.data.description.trim() : "";
            content = { ...base, preview: `${who} ${created ? "created this task for you" : "assigned this task to you"}.`, eyebrow, heading: task.title,
                intro: `${who} ${created ? "created this task and assigned it to you" : "assigned this task to you"}.`, facts, quote: description ? { text: description.length > 600 ? `${description.slice(0, 599)}…` : description } : undefined, button };
            break;
        }
        case "decisions":
            subject = `${data.decisionKey ?? "A decision"} has an objection: ${task.task_key} waits on it`;
            content = { ...base, preview: `${who} objected to a decision this task waits on.`, eyebrow, heading: task.title,
                intro: `${who} objected to ${data.decisionKey ?? "a decision"}, which this task waits on. The task keeps its status until the decision is settled.`, quote: event?.data?.objection ? { text: String(event.data.objection), by: who } : undefined, button };
            break;
        default:
            subject = data.blockersRemoved ? `All blockers cleared on ${task.task_key}: ${task.title}` : `${task.task_key} updated: ${task.title}`;
            content = { ...base, preview: data.blockersRemoved ? "All recorded blockers are cleared. This task is ready to pick up." : `${who}: ${operationLabel(String(data.operation)).toLowerCase()}.`, eyebrow, heading: task.title,
                intro: data.blockersRemoved ? "All recorded task and decision blockers are cleared. PACT moved this task back to its ready status." : `${who} made a change: ${operationLabel(String(data.operation)).toLowerCase()}.`, facts, button };
    }
    return { to: user.email, subject, ...renderEmail(content), settingsUrl };
}

/** Send queued notification emails. Claims a bounded batch, sends outside the claim transaction and
 *  records each outcome fenced by its attempt, the same way agent webhooks are delivered. A person's
 *  current choices are read again here, so turning a kind of email off stops what is already queued,
 *  and a notification read in the app before its email went out is not emailed at all. */
export async function deliverEmails(limit = 10, transport?: EmailTransport) {
    if (process.env.PACT_JOBS_ENABLED !== "true") return { disabled: true };
    if (!emailConfigured()) return { disabled: true, reason: "email not configured" };
    const claimed: Claimed[] = await transaction(async tx => {
        await tx.query("UPDATE pact.email_deliveries SET state='failed',last_error='Delivery lease expired after final attempt' WHERE state='sending' AND available_at<=now() AND attempts>=$1", [maxEmailAttempts]);
        const rows: Claimed[] = (await tx.query(`SELECT id,notification_id,user_id,category,attempts FROM pact.email_deliveries
            WHERE state IN ('pending','sending') AND available_at<=now() AND attempts<$2 ORDER BY available_at,id LIMIT $1 FOR UPDATE SKIP LOCKED`,
            [Math.max(1, Math.min(10, Math.floor(limit) || 10)), maxEmailAttempts])).rows;
        // Ten sends at their longest SMTP timeouts still finish inside this ten-minute lease.
        if (rows.length) await tx.query("UPDATE pact.email_deliveries SET state='sending',attempts=attempts+1,available_at=now()+interval '10 minutes' WHERE id=ANY($1::uuid[])", [rows.map(row => row.id)]);
        for (const row of rows) row.attempts++;
        return rows;
    });
    const db = database();
    const finish = async (row: Claimed, state: string, error: string | null, retryMinutes = 0) =>
        (await db.query(`UPDATE pact.email_deliveries SET state=$2,last_error=$4,available_at=now()+($5||' minutes')::interval${state === "delivered" ? ",delivered_at=now()" : ""} WHERE id=$1 AND state='sending' AND attempts=$3`,
            [row.id, state, row.attempts, error, String(retryMinutes)])).rowCount ?? 0;
    let delivered = 0, failed = 0, skipped = 0;
    const smtp = claimed.length ? transport ?? openEmailTransport() : null;
    try {
        for (const row of claimed) {
            const notification = (await db.query("SELECT * FROM pact.notifications WHERE id=$1", [row.notification_id])).rows[0];
            const preferences = await readEmailPreferences(db, row.user_id);
            let skip: string | null = null;
            if (!notification) skip = "Notification no longer exists";
            else if (notification.read_at) skip = "Read in the app before the email went out";
            else if (Date.now() - new Date(notification.created_at).getTime() > STALE_HOURS * 3600_000) skip = `Older than ${STALE_HOURS} hours`;
            else if (!preferences.enabled || !preferences[row.category]) skip = "Turned off in the person's email settings";
            const email = skip ? null : await composeEmail(db, notification, row.category).catch(() => null);
            if (!skip && !email) skip = "Nothing to send: the account, task or board is unavailable";
            if (skip || !email) { skipped += await finish(row, "skipped", skip); continue; }
            try {
                await smtp!.sendMail({ from: fromAddress(), to: email.to, subject: email.subject, html: email.html, text: email.text,
                    headers: { "List-Unsubscribe": `<${email.settingsUrl}>`, "Auto-Submitted": "auto-generated", "X-PACT-Notification": row.notification_id } });
                delivered += await finish(row, "delivered", null);
            } catch (error) {
                const message = error instanceof Error ? error.message.slice(0, 300) : "SMTP delivery failed";
                const exhausted = row.attempts >= maxEmailAttempts;
                failed += await finish(row, exhausted ? "failed" : "pending", message, exhausted ? 0 : 2 ** row.attempts);
            }
        }
    } finally {
        if (!transport) smtp?.close?.();
    }
    return { claimed: claimed.length, delivered, failed, skipped };
}
