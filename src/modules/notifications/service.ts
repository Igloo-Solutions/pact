import { z } from "zod";
import { authorize, keyBoardIds, recipientId, type Actor } from "../identity";
import { fail, transaction, type Transaction } from "../db";
import { readInAppPreferences } from "./in-app-preferences";
import { NOTIFICATION_CATEGORIES, type InAppPreferences, type Notification, type NotificationPage } from "./contracts";

export const notificationFeedInput = z.object({
    filter: z.enum(["inbox", "unread", "archived", "history"]).default("inbox"),
    category: z.enum(NOTIFICATION_CATEGORIES).optional(),
    cursor: z.string().min(1).max(512).optional(), limit: z.number().int().min(1).max(100).default(30),
}).strict();
export const notificationUpdateInput = z.object({
    action: z.enum(["read", "unread", "archive", "restore", "read-all"]),
    ids: z.array(z.string().uuid()).min(1).max(100).optional(),
}).strict().refine(args => args.action === "read-all" ? !args.ids : !!args.ids, "Provide notification IDs, or use read-all without IDs");
export const notificationListInput = z.object({
    readIds: z.array(z.string().uuid()).max(100).optional(), unreadOnly: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(200),
}).strict();

/** Read and personal-state writes use the same live recipient and board restrictions. */
async function inbox(tx: Transaction, actor: Actor) {
    await authorize(tx, actor);
    if (actor.keyId && !actor.agentId) fail("FORBIDDEN", "Notifications require a human session or a key with an agent identity");
    const recipient = recipientId(actor);
    const boards = actor.keyId ? await keyBoardIds(tx, actor.keyId) : null;
    return { recipient, boards, preferences: await readInAppPreferences(tx, recipient) };
}
const visible = `n.user_id=$1 AND ($2::text[] IS NULL OR COALESCE(t.board_id::text,n.data->>'boardId')=ANY($2::text[]))`;
const allowed = (preferences: InAppPreferences) => preferences.enabled ? NOTIFICATION_CATEGORIES.filter(c => preferences[c]) : [];
async function unreadCount(tx: Transaction, scope: Awaited<ReturnType<typeof inbox>>) {
    return (await tx.query(`SELECT count(*)::int AS unread FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id
        WHERE ${visible} AND n.read_at IS NULL AND n.archived_at IS NULL AND n.category=ANY($3::text[])`,
        [scope.recipient, scope.boards, allowed(scope.preferences)])).rows[0].unread as number;
}
const cursorSchema = z.object({ at: z.string().datetime(), id: z.string().uuid() }).strict();
function decodeCursor(value?: string) {
    if (!value) return null;
    try { return cursorSchema.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8"))); }
    catch { fail("VALIDATION_ERROR", "Invalid notification cursor"); }
}

export async function notificationFeed(actor: Actor, input: unknown): Promise<NotificationPage> {
    const args = notificationFeedInput.parse(input ?? {}), cursor = decodeCursor(args.cursor);
    return transaction(async tx => {
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        const scope = await inbox(tx, actor);
        const active = ["inbox", "unread"].includes(args.filter);
        const result = await tx.query(`WITH totals AS (
            SELECT count(*)::int AS unread FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id
            WHERE ${visible} AND n.read_at IS NULL AND n.archived_at IS NULL AND n.category=ANY($5::text[])
        ), page AS (
            SELECT n.*,to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
            COALESCE(NULLIF(u.display_name,''),u.handle,u.email,a.name) AS "actorName"
            FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id
            LEFT JOIN users u ON u.id::text=CASE WHEN n.data->>'actor' LIKE 'user:%' THEN substring(n.data->>'actor' FROM 6)
                WHEN n.data->>'actor' LIKE 'key:%' THEN split_part(n.data->>'actor',':',3) END
            LEFT JOIN pact.agents a ON a.id::text=CASE WHEN n.data->>'actor' LIKE 'agent:%' THEN substring(n.data->>'actor' FROM 7) END
            WHERE ${visible} AND ($3::text IS NULL OR n.category=$3)
            AND ($4::boolean=false OR (n.archived_at IS NULL AND n.category=ANY($5::text[])))
            AND ($6::text<>'unread' OR n.read_at IS NULL)
            AND ($6::text<>'archived' OR n.archived_at IS NOT NULL)
            AND ($7::timestamptz IS NULL OR (n.created_at,n.id)<($7::timestamptz,$8::uuid))
            ORDER BY n.created_at DESC,n.id DESC LIMIT $9
        ) SELECT page.*,totals.unread FROM totals LEFT JOIN page ON true ORDER BY page.created_at DESC,page.id DESC`,
            [scope.recipient, scope.boards, args.category ?? null, active, allowed(scope.preferences), args.filter, cursor?.at ?? null, cursor?.id ?? null, args.limit + 1]);
        const rows = result.rows.flatMap(({ unread: _unread, cursor_at, ...row }) =>
            row.id ? [{ ...row, created_at: cursor_at } as Notification] : []);
        const data = rows.slice(0, args.limit), last = data.at(-1);
        return { data, nextCursor: rows.length > args.limit && last ? Buffer.from(JSON.stringify({ at: last.created_at, id: last.id })).toString("base64url") : null,
            unread: result.rows[0].unread, preferences: scope.preferences };
    });
}

export async function updateNotifications(actor: Actor, input: unknown) {
    const args = notificationUpdateInput.parse(input);
    return transaction(async tx => {
        const scope = await inbox(tx, actor);
        const setting = args.action === "unread" ? "read_at=NULL" : args.action === "archive" ? "archived_at=COALESCE(n.archived_at,now())"
            : args.action === "restore" ? "archived_at=NULL" : "read_at=COALESCE(n.read_at,now())";
        const selection = args.action === "read-all" ? "n.read_at IS NULL AND n.archived_at IS NULL AND n.category=ANY($3::text[])" : "n.id=ANY($3::uuid[])";
        const result = await tx.query(`UPDATE pact.notifications n SET ${setting} WHERE n.id IN (
            SELECT n.id FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id WHERE ${visible} AND ${selection})`,
            [scope.recipient, scope.boards, args.action === "read-all" ? allowed(scope.preferences) : args.ids]);
        return { updated: result.rowCount ?? 0 };
    });
}

/** Retain the original MCP array contract and acknowledgement input. Archived entries remain history. */
export async function notifications(actor: Actor, input: unknown) {
    const args = notificationListInput.parse(input ?? {});
    return transaction(async tx => {
        const scope = await inbox(tx, actor);
        if (args.readIds?.length) await tx.query(`UPDATE pact.notifications n SET read_at=COALESCE(n.read_at,now()) WHERE n.id IN (
            SELECT n.id FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id WHERE ${visible} AND n.id=ANY($3::uuid[]))`,
            [scope.recipient, scope.boards, args.readIds]);
        return (await tx.query(`SELECT n.* FROM pact.notifications n LEFT JOIN pact.tasks t ON t.id=n.task_id
            WHERE ${visible} AND ($3=false OR n.read_at IS NULL) ORDER BY n.created_at DESC,n.id DESC LIMIT $4`,
            [scope.recipient, scope.boards, args.unreadOnly, args.limit])).rows;
    });
}
export const notificationTotalsInput = z.object({}).strict();
export async function notificationTotals(actor: Actor, input: unknown) {
    notificationTotalsInput.parse(input ?? {});
    return transaction(async tx => ({ unread: await unreadCount(tx, await inbox(tx, actor)) }));
}
