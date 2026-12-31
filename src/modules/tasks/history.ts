import { z } from "zod";
import { decodeCursor, encodeCursor } from "../cursor";
import { fail, hash, type Transaction } from "../db";
import { actorId, type Actor } from "../identity";

export const historyKind = z.enum(["comments", "activity"]);
const cursorSchema = z.object({ binding: z.string(), before: z.string().datetime(), id: z.string().uuid() }).strict();
export async function readTaskHistory(tx: Transaction, actor: Actor, taskId: string, kind: z.infer<typeof historyKind>, limit: number, cursor?: string) {
    const binding = hash({ actor: actorId(actor), taskId, kind });
    const before = cursor ? cursorSchema.parse(decodeCursor(cursor)) : undefined;
    if (before && before.binding !== binding) fail("VALIDATION_ERROR", "Cursor does not match this task history");
    const table = kind === "comments" ? "pact.comments" : "pact.events";
    // Keep microseconds in the cursor rather than rounding through a JavaScript Date.
    const rows = (await tx.query(`SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_time
        FROM ${table} WHERE task_id=$1 ${before ? "AND (created_at,id)<($3::timestamptz,$4::uuid)" : ""}
        ORDER BY created_at DESC,id DESC LIMIT $2`, before ? [taskId, limit + 1, before.before, before.id] : [taskId, limit + 1])).rows;
    const page = rows.slice(0, limit), oldest = page.at(-1);
    return {
        data: page.reverse().map(({ cursor_time, ...row }) => row),
        nextCursor: rows.length > limit && oldest ? encodeCursor({ binding, before: oldest.cursor_time, id: oldest.id }) : null,
    };
}
