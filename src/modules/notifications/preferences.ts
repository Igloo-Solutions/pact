import { z } from "zod";
import { transaction, fail, type Transaction } from "../db";
import { authorize, assigneeRecipient, type Actor } from "../identity";
import { emailConfigured } from "@/lib/email";
import { EMAIL_CATEGORIES, type NotificationCategory } from "./contracts";

/** What a person can choose to receive by email. The in-app inbox always gets every notification;
 *  these only decide which of them also arrive as an email. */
export { EMAIL_CATEGORIES } from "./contracts";
export type EmailCategory = typeof EMAIL_CATEGORIES[number];
export type EmailPreferences = { enabled: boolean; version: number } & Record<EmailCategory, boolean>;

/** Only the daily summary arrives by email until a person turns more on, so switching email on for
 *  an installation never floods anyone; everything still reaches the inbox in the app. */
export const DEFAULT_EMAIL_PREFERENCES: EmailPreferences = { enabled: true, assigned: false, offered: false, mentioned: false, comments: false, updates: false, decisions: false, digest: true, version: 0 };

const COLUMNS = `enabled,${EMAIL_CATEGORIES.join(",")},version`;

export async function readEmailPreferences(client: Pick<Transaction, "query">, userId: string): Promise<EmailPreferences> {
    const row = (await client.query(`SELECT ${COLUMNS} FROM pact.email_preferences WHERE user_id=$1`, [userId])).rows[0];
    return row ? { ...DEFAULT_EMAIL_PREFERENCES, ...row } : { ...DEFAULT_EMAIL_PREFERENCES };
}

/** Which email a notification is, or null when it should never be emailed (an edited comment, say).
 *  A task notification's reason says why the person hears about the task; the event says what happened. */
export function emailCategory(input: { operation: string; reason: string; recipient: string; data?: Record<string, unknown> | null }): EmailCategory | null {
    if (input.recipient.startsWith("agent:")) return null;
    if (input.operation === "tasks.comment" && input.reason !== "mentioned" && input.data?.before) return null;
    const category = notificationCategory(input);
    return category === "releases" || category === "intake" ? null : category;
}

/** In-app categorization includes agents and edited comments. Email can suppress those separately. */
export function notificationCategory(input: { operation: string; reason: string; recipient: string; data?: Record<string, unknown> | null }): NotificationCategory {
    const { operation, reason, recipient } = input;
    if (operation === "release.published") return "releases";
    if (operation === "inbound_email.attention") return "intake";
    if (operation === "daily-digest") return "digest";
    if (reason === "offered") return "offered";
    if (reason === "mentioned") return "mentioned";
    if (operation.startsWith("decision.") || operation === "milestone.request_opened") return "decisions";
    const before = (input.data?.before ?? null) as { assigneeId?: unknown } | null;
    const after = (input.data?.after ?? null) as { assigneeId?: unknown } | null;
    const assignee = typeof after?.assigneeId === "string" && after.assigneeId ? assigneeRecipient(after.assigneeId) : null;
    if ((operation === "tasks.create" || operation === "tasks.update") && assignee === recipient && before?.assigneeId !== after?.assigneeId) return "assigned";
    // Work sent back by a review is the builder's to pick up, including when they stayed assigned during the review.
    const review = (input.data?.review ?? null) as { outcome?: unknown } | null;
    if (review?.outcome === "changes_requested" && assignee === recipient) return "assigned";
    if (operation === "tasks.comment") return before ? "updates" : "comments";
    return "updates";
}

/** Queue an email for a notification that was just written, when email is on for this installation
 *  and the person wants this kind. Their choice is read again at sending, so turning a kind off
 *  also stops what is already queued. */
export async function queueEmail(tx: Transaction, notificationId: string, recipient: string, category: EmailCategory | null) {
    if (!category || !emailConfigured() || recipient.startsWith("agent:")) return;
    const preferences = await readEmailPreferences(tx, recipient);
    if (!preferences.enabled || !preferences[category]) return;
    await tx.query("INSERT INTO pact.email_deliveries(id,notification_id,user_id,category) VALUES(gen_random_uuid(),$1,$2,$3) ON CONFLICT(notification_id) DO NOTHING", [notificationId, recipient, category]);
}

function person(actor: Actor): string {
    if (actor.keyId && actor.agentId) fail("FORBIDDEN", "Agents are not emailed; email settings belong to people");
    return String(actor.userId);
}

export const emailPreferencesInput = z.object({}).strict();
/** The caller's own email settings, with whether this installation sends email at all. */
export async function emailPreferences(actor: Actor, input: unknown) {
    emailPreferencesInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor);
        const userId = person(actor);
        return { ...(await readEmailPreferences(tx, userId)), available: emailConfigured() };
    });
}

export const saveEmailPreferencesInput = z.object({
    enabled: z.boolean().optional(),
    ...Object.fromEntries(EMAIL_CATEGORIES.map(category => [category, z.boolean().optional()])) as Record<EmailCategory, z.ZodOptional<z.ZodBoolean>>,
    expectedVersion: z.number().int().nonnegative().optional(),
}).strict();
/** Change the caller's own email settings. Omitted choices keep their value. Nobody sets another
 *  person's email settings, administrators included, and a key cannot: an agent acting for someone
 *  must not be able to silence what reaches them. */
export async function saveEmailPreferences(actor: Actor, input: unknown) {
    const args = saveEmailPreferencesInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor);
        const userId = person(actor);
        if (actor.keyId) fail("FORBIDDEN", "Change email settings from your profile in the browser");
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.email_preferences:'||$1,0))", [userId]);
        const current = await readEmailPreferences(tx, userId);
        if (args.expectedVersion !== undefined && args.expectedVersion !== current.version) fail("VERSION_CONFLICT", "Your email settings changed elsewhere; reload them", { current });
        const next = { ...current, ...Object.fromEntries(Object.entries(args).filter(([key, value]) => key !== "expectedVersion" && value !== undefined)) };
        const values = [userId, next.enabled, ...EMAIL_CATEGORIES.map(category => next[category])];
        const row = (await tx.query(`INSERT INTO pact.email_preferences(user_id,enabled,${EMAIL_CATEGORIES.join(",")}) VALUES($1,$2,${EMAIL_CATEGORIES.map((_, i) => `$${i + 3}`).join(",")})
            ON CONFLICT(user_id) DO UPDATE SET enabled=EXCLUDED.enabled,${EMAIL_CATEGORIES.map(c => `${c}=EXCLUDED.${c}`).join(",")},version=pact.email_preferences.version+1,updated_at=now()
            RETURNING ${COLUMNS}`, values)).rows[0];
        return { ...row, available: emailConfigured() };
    });
}
