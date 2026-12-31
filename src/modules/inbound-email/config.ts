import { z } from "zod";
import { fail, receipt, transaction, type Transaction } from "../db";
import { actorId, authorize, type Actor } from "../identity";
import { publicOrigin } from "../../lib/env";
import { newTask, type TaskData } from "../tasks/contracts";
import { event, validateTask, type Board } from "../tasks/service";
import { normalizeAddress } from "./parse";
import { transportStatus } from "./transport";

/** Which address goes to which board is this instance's configuration, never code. A route names a
 *  recipient address and the board its mail becomes tasks on, with the type, status and priority a new
 *  task starts with, fixed custom field values (a `source` marker, a topic) and which of the board's
 *  text fields receive the sender and recipient. */
const address = z.string().trim().toLowerCase().max(320).regex(/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/, "Enter a full email address");
const senderPattern = z.string().trim().toLowerCase().max(320).regex(/^(?:[^\s@<>,;"]+)?@[^\s@<>,;"]+\.[^\s@<>,;"]+$/, "Enter an address, or @domain for a whole domain");
const fieldId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const MAPPED_VALUES = ["senderAddress", "replyAddress", "senderName", "originalRecipient", "subject", "messageId"] as const;
export type MappedValue = (typeof MAPPED_VALUES)[number];
const target = z.object({
    boardId: z.string().uuid(),
    type: z.string().min(1).max(100), statusId: z.string().min(1).max(100), priorityId: z.string().min(1).max(100),
    availableTo: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    assigneeId: z.string().max(100).nullable().default(null),
    /** Fixed values for the board's custom fields, in the same shape tasks.create takes. */
    customValues: z.record(z.string(),z.unknown()).prefault({}).refine(value => Buffer.byteLength(JSON.stringify(value)) <= 20000, "Fixed field values exceed 20KB"),
    /** Text fields on the board that receive a value from the message. */
    fields: z.object(Object.fromEntries(MAPPED_VALUES.map(name => [name, fieldId.optional()])) as Record<MappedValue, z.ZodOptional<typeof fieldId>>).strict().prefault({}),
}).strict();
export type Target = z.infer<typeof target>;
const route = target.extend({ address }).strict();
export const inboundEmailDefinition = z.object({
    routes: z.array(route).max(100).default([]).refine(routes => new Set(routes.map(entry => entry.address)).size === routes.length, "Each address can have one route"),
    /** Where mail for an address with no route goes. Without one it waits in the unrouted queue. */
    fallback: target.nullable().default(null),
    /** Headers the receiving mail system adds to say who the message was first addressed to, in order of preference. */
    recipientHeaders: z.array(z.string().regex(/^[A-Za-z0-9-]{1,80}$/)).max(10).default(["X-Gm-Original-To", "X-Original-To"]),
    /** A message answering one PACT already holds becomes a comment on that task. */
    threadReplies: z.boolean().default(true),
    ignoreAutoSubmitted: z.boolean().default(true),
    ignoreBounces: z.boolean().default(true),
    ignoreMailingLists: z.boolean().default(true),
    /** Senders whose automated or list mail is still wanted (a website form), and who are not rate limited. */
    trustedSenders: z.array(senderPattern).max(200).default([]),
    blockedSenders: z.array(senderPattern).max(200).default([]),
    maxPerSenderPerHour: z.number().int().min(1).max(10000).default(20),
    /** Where staff can open the original, with `{messageId}` standing for the URL-encoded Message-ID. */
    messageLinkTemplate: z.string().trim().max(500).nullable().default(null).refine(value => {
        if (value === null) return true;
        try { return new URL(value.replaceAll("{messageId}", "x")).protocol === "https:" && value.includes("{messageId}"); } catch { return false; }
    }, "Use an https address containing {messageId}"),
}).strict();
export type InboundEmailDefinition = z.infer<typeof inboundEmailDefinition>;
/** `enabled` or `definition` left out keeps its saved value, so an agent can switch intake off without echoing
 *  the routes, or change the routes without touching the switch. Within a definition, each key sent replaces
 *  that key's saved value (`routes` the whole list) and the keys left out are kept. */
export const configureInboundEmailInput = z.object({ enabled: z.boolean().optional(), definition: inboundEmailDefinition.optional(), expectedVersion: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict()
    .refine(value => value.enabled !== undefined || value.definition !== undefined, "Send enabled, definition or both");
export const inboundEmailSettingsInput = z.object({}).strict();
/** `savedByUserId` is the administrator who last saved, for the record. The intake does not act with that
 *  member's authority, so it keeps working when they are disabled or leave. */
export type InboundEmailSettings = { enabled: boolean; definition: InboundEmailDefinition; savedByUserId: string | null; version: number };

/** Who may administer email intake: an administrator's browser session, or a key sponsored by an administrator
 *  that carries email:manage with tasks:read (tasks:write to change anything) and reaches every board. Intake spans
 *  the workspace, one queue for mail to every board and routes that can send mail to any of them, so a key limited
 *  to some boards cannot administer it. Browser and MCP calls pass the same check on every request. */
export async function authorizeIntake(tx: Transaction, actor: Actor, write: boolean) {
    await authorize(tx, actor, write, undefined, true, "tasks", "email:manage");
    if (actor.keyId && !(await tx.query("SELECT all_boards FROM api_keys WHERE key_id=$1", [actor.keyId])).rows[0]?.all_boards)
        fail("FORBIDDEN", "Email intake covers every board: give this key all boards on the MCP page");
}

export const senderMatches = (patterns: string[], sender: string) => patterns.some(pattern => pattern.startsWith("@") ? sender.endsWith(pattern) : sender === pattern);

/** The route for a recipient. `name+tag@` falls back to `name@`, so plus-addressed mail follows its mailbox. */
export function routeFor(definition: InboundEmailDefinition, recipient: string | null): { target: Target; matched: string } | null {
    if (recipient) {
        const exact = normalizeAddress(recipient), [local, domain] = exact.split("@");
        for (const candidate of [exact, `${local.split("+")[0]}@${domain}`]) {
            const found = definition.routes.find(entry => entry.address === candidate);
            if (found) return { target: found, matched: found.address };
        }
    }
    return definition.fallback ? { target: definition.fallback, matched: "fallback" } : null;
}

const MAPPED_SAMPLE: Record<MappedValue, string> = { senderAddress: "sender@example.invalid", replyAddress: "sender@example.invalid", senderName: "Sender", originalRecipient: "recipient@example.invalid", subject: "Subject", messageId: "<id@example.invalid>" };
/** The task a route produces for one message. Mapped values are cut to what their field can hold. */
export function taskPatchFor(board: Board, route: Target, values: Partial<Record<MappedValue, string | null>>, content: Pick<TaskData, "title" | "description" | "externalLinks">): TaskData {
    const customValues: Record<string, unknown> = { ...route.customValues };
    for (const name of MAPPED_VALUES) {
        const id = route.fields[name], value = values[name];
        if (!id || !value) continue;
        const field = board.definition.fields.find(entry => entry.id === id);
        if (!field || field.retired || !["text", "long-text"].includes(field.type)) fail("VALIDATION_ERROR", `The mapped field ${id} is not an active text field on ${board.name}`);
        customValues[id] = value.slice(0, field.type === "text" ? 1000 : 10000);
    }
    return { ...newTask(), type: route.type, statusId: route.statusId, priorityId: route.priorityId, assigneeId: route.assigneeId, availableTo: route.availableTo, customValues, ...content };
}

/** A route is checked against its board when it is saved, so a typo is an error on the settings page
 *  rather than a message that fails later. The board can still change afterwards; a message that then
 *  no longer fits waits in the failed queue with the reason. */
async function validateTarget(tx: Transaction, target: Target, label: string) {
    const board: Board | undefined = (await tx.query("SELECT * FROM pact.boards WHERE id=$1", [target.boardId])).rows[0];
    if (!board) fail("VALIDATION_ERROR", `${label}: board not found`);
    if (board.archived) fail("VALIDATION_ERROR", `${label}: ${board.name} is archived`);
    try {
        const patch = taskPatchFor(board, target, MAPPED_SAMPLE, { title: "Sample", description: "" });
        await validateTask(tx, board, patch);
        target.availableTo = patch.availableTo ?? [];
        target.assigneeId = patch.assigneeId ?? null;
    }
    catch (error) { fail("VALIDATION_ERROR", `${label}: ${error instanceof Error && "code" in error ? error.message : "the task settings do not fit this board"}`); }
}

export async function readInboundEmailSettings(tx: Pick<Transaction, "query">, lock = false): Promise<InboundEmailSettings> {
    const row = (await tx.query(`SELECT enabled,definition,owner_user_id,version FROM pact.inbound_email_settings WHERE id${lock ? " FOR UPDATE" : ""}`)).rows[0];
    if (!row) fail("DEPENDENCY_UNAVAILABLE", "Apply the platform migrations before using email intake");
    return { enabled: row.enabled, definition: inboundEmailDefinition.parse(row.definition ?? {}), savedByUserId: row.owner_user_id, version: row.version };
}

const QUEUE_STATES = ["received", "processed", "ignored", "unrouted", "failed", "refused", "dismissed"] as const;
/** Live keys carrying email:manage under an active administrator, and whether each can use it: the grant needs
 *  tasks:read to read, tasks:write to change, and every board. Shown to browser sessions only. */
const AGENT_ACCESS = `SELECT k.name,a.handle,COALESCE(NULLIF(u.display_name,''),u.email) AS sponsor,k.all_boards AS "allBoards",
        EXISTS(SELECT 1 FROM api_keys_scopes s WHERE s.parent_id=k.id AND s.value='tasks:read') AS "canRead",
        EXISTS(SELECT 1 FROM api_keys_scopes s WHERE s.parent_id=k.id AND s.value='tasks:write') AS "canChange",
        k.expires_at AS "expiresAt",k.last_used_at AS "lastUsedAt"
    FROM api_keys k JOIN users u ON u.id=k.created_by_id LEFT JOIN pact.agents a ON a.id::text=k.agent_id::text
    WHERE k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now()) AND u.role='admin' AND NOT COALESCE(u.disabled,false) AND NOT COALESCE(a.disabled,false)
        AND EXISTS(SELECT 1 FROM api_keys_scopes s WHERE s.parent_id=k.id AND s.value='email:manage')
    ORDER BY a.handle NULLS LAST,k.name,k.id LIMIT 200`;
/** The latest saves, retries, acceptances and dismissals, newest first, with who made each. These events have no
 *  board, so no board's activity shows them; this is where administrators see what agents changed. */
const HISTORY = `SELECT e.id,e.operation,e.created_at AS "at",e.data,
        CASE WHEN e.actor LIKE 'agent:%' THEN 'agent' WHEN e.actor LIKE 'key:%' THEN 'key' WHEN e.actor LIKE 'user:%' THEN 'member' ELSE 'other' END AS "actorKind",
        COALESCE(CASE WHEN e.actor LIKE 'agent:%' THEN '@'||a.handle END,NULLIF(u.display_name,''),u.email,NULLIF(ku.display_name,''),ku.email,e.actor) AS "actorName"
    FROM pact.events e
    LEFT JOIN pact.agents a ON e.actor LIKE 'agent:%' AND a.id::text=substring(e.actor from 7)
    LEFT JOIN users u ON e.actor LIKE 'user:%' AND u.id::text=substring(e.actor from 6)
    LEFT JOIN users ku ON e.actor LIKE 'key:%' AND ku.id::text=split_part(e.actor,':',3)
    WHERE e.board_id IS NULL AND e.operation IN ('inbound_email.configure','inbound_email.resolve')
    ORDER BY e.seq DESC LIMIT 25`;
type HistoryRow = { id: string; operation: string; at: string; actorKind: string; actorName: string; data: { before?: InboundEmailSettings; after?: InboundEmailSettings; action?: string; from?: string } };
/** One history entry, without the definitions themselves: which settings a save changed, and what a resolve did. */
function historyEntry(row: HistoryRow) {
    const { data, ...entry } = row;
    if (row.operation === "inbound_email.resolve") return { ...entry, action: data.action ?? null, from: data.from ?? null };
    const before = data.before?.definition as Record<string, unknown> | undefined, after = data.after?.definition as Record<string, unknown> | undefined;
    // In the definition's own order: stored JSON orders keys by length, which says nothing to a reader.
    const changed = after ? Object.keys(inboundEmailDefinition.shape).filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after[key])) : [];
    return { ...entry, changed, enabled: data.after && data.before?.enabled !== data.after.enabled ? data.after.enabled : null };
}
/** Settings, what the operator has set in the environment (never the secret itself), who saved last and through
 *  which agent, and the queue counts. A browser session also sees which agent keys can administer intake and the
 *  recent changes. */
export async function inboundEmailSettings(actor: Actor, input: unknown) {
    inboundEmailSettingsInput.parse(input ?? {});
    return transaction(async tx => {
        await authorizeIntake(tx, actor, false);
        const settings = await readInboundEmailSettings(tx);
        const counted = (await tx.query("SELECT state,count(*)::int AS n FROM pact.inbound_emails GROUP BY state")).rows as { state: string; n: number }[];
        const savedBy = settings.savedByUserId ? (await tx.query("SELECT id::text AS id,email,display_name AS \"displayName\",COALESCE(disabled,false) AS disabled,role FROM users WHERE id::text=$1", [settings.savedByUserId])).rows[0] ?? null : null;
        const saved = (await tx.query("SELECT updated_by,updated_at FROM pact.inbound_email_settings WHERE id")).rows[0];
        // A save through an agent key records the agent; the sponsor is savedBy.
        const agentId = typeof saved?.updated_by === "string" && saved.updated_by.startsWith("agent:") ? saved.updated_by.slice(6) : null;
        const savedThrough = agentId ? (await tx.query("SELECT handle,name FROM pact.agents WHERE id::text=$1", [agentId])).rows[0] ?? null : null;
        const browser = !actor.keyId ? { agentAccess: (await tx.query(AGENT_ACCESS)).rows, history: ((await tx.query(HISTORY)).rows as HistoryRow[]).map(historyEntry) } : {};
        return { ...settings, savedBy, savedThrough, savedAt: settings.savedByUserId ? saved?.updated_at ?? null : null, transport: { endpoint: `${publicOrigin()}/api/inbound-email`, ...transportStatus() },
            counts: Object.fromEntries(QUEUE_STATES.map(state => [state, counted.find(row => row.state === state)?.n ?? 0])), ...browser };
    });
}

/** Save the routes and switch: an administrator's browser session, or an administrator-sponsored key with
 *  email:manage (see authorizeIntake). Saving is the authorization: the intake then creates tasks and comments
 *  as itself (`service:inbound-email`) under these routes, which are checked against their boards now and again
 *  for every message. It does not borrow the saving account, so it keeps working when that person is disabled,
 *  demoted or leaves; the settings record who saved them, and any administrator can change or switch them off. */
export async function configureInboundEmail(actor: Actor, input: unknown) {
    const args = configureInboundEmailInput.parse(input);
    // The definition's keys the caller sent. The strict schema has already refused any other key.
    const sent = args.definition ? Object.keys((input as { definition: object }).definition).sort() as (keyof InboundEmailDefinition)[] : [];
    return transaction(async tx => {
        await authorizeIntake(tx, actor, true);
        return receipt(tx, actorId(actor), "inbound_email.configure", args.idempotencyKey, { ...args, sent }, async () => {
            const previous = await readInboundEmailSettings(tx, true);
            if (previous.version !== args.expectedVersion) fail("VERSION_CONFLICT", "Email intake settings changed; reload before saving", { version: previous.version });
            const enabled = args.enabled ?? previous.enabled;
            const definition = args.definition ? inboundEmailDefinition.parse({ ...previous.definition, ...Object.fromEntries(sent.map(key => [key, args.definition![key]])) }) : previous.definition;
            // Routes are checked when they change or intake is switched on. Pausing intake or changing its screening
            // never fails on a route that has stopped fitting its board since; that route's messages say so instead.
            if (sent.includes("routes") || sent.includes("fallback") || enabled && !previous.enabled) {
                for (const entry of definition.routes) await validateTarget(tx, entry, entry.address);
                if (definition.fallback) await validateTarget(tx, definition.fallback, "Fallback");
            }
            if (enabled && !definition.routes.length && !definition.fallback) fail("VALIDATION_ERROR", "Add a route or a fallback before enabling email intake");
            const row = (await tx.query("UPDATE pact.inbound_email_settings SET enabled=$1,definition=$2,owner_user_id=$3,version=version+1,updated_by=$4,updated_at=now() WHERE id RETURNING enabled,definition,owner_user_id,version",
                [enabled, JSON.stringify(definition), actor.userId, actorId(actor)])).rows[0];
            const after: InboundEmailSettings = { enabled: row.enabled, definition, savedByUserId: row.owner_user_id, version: row.version };
            await event(tx, actor, null, null, "inbound_email.configure", { before: previous, after });
            return after;
        });
    });
}
