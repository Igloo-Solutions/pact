import { createHash } from "node:crypto";
import { sessionFromHeaders } from "@/modules/accounts/sessions";
import { database } from "@/modules/db";

export const dynamic = "force-dynamic";

/** A member's picture, served as an image rather than carried inside every list that names them.
 *  `members.list` used to return the bytes inline as a data URL, so resolving one handle paid for
 *  everyone's photograph; it now returns this address. Pictures are private to signed-in members and
 *  change rarely, so the response is cached per member against a hash of the bytes. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
    const session = await sessionFromHeaders(request.headers);
    if (!session || session.user.disabled) return new Response("Sign in to continue", { status: 401, headers: { "Cache-Control": "no-store" } });
    const { id } = await context.params;
    if (!/^\d{1,10}$/.test(id)) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

    const stored = (await database().query("SELECT avatar FROM public.users WHERE id=$1", [Number(id)])).rows[0]?.avatar as string | null | undefined;
    const parsed = /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/i.exec(stored ?? "");
    if (!parsed) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

    const [, contentType, base64] = parsed;
    const bytes = Buffer.from(base64, "base64");
    const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`;
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "private, max-age=300" } });
    return new Response(new Uint8Array(bytes), {
        headers: { "Content-Type": contentType, "Content-Length": String(bytes.length), ETag: etag, "Cache-Control": "private, max-age=300", "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff" },
    });
}
