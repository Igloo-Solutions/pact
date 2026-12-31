import { assertOwnOrigin } from "@/lib/security";
import { revokeSessions, sessionFromHeaders } from "@/modules/accounts/sessions";
import { expiredSessionCookie } from "@/modules/accounts/tokens";
import { outsideProxy } from "@/lib/route-policy";

export const dynamic = "force-dynamic";

/** Sign out this session, or every session with `?allSessions=true`. The server row is removed, so a
 *  copied cookie cannot revive it. */
async function handlePost(request: Request) {
    const headers = new Headers({ "Cache-Control": "no-store" });
    try {
        assertOwnOrigin(request.headers);
    } catch {
        return Response.json({ errors: [{ message: "Sign-out requires this site's origin" }] }, { status: 403, headers });
    }
    try {
        const session = await sessionFromHeaders(request.headers);
        if (!session) return Response.json({ errors: [{ message: "Session unavailable" }] }, { status: 400, headers });
        const allSessions = new URL(request.url).searchParams.get("allSessions") === "true";
        await revokeSessions(session.user.id, session.sid, allSessions);
        headers.set("Set-Cookie", expiredSessionCookie());
        return Response.json({ message: "Logged out successfully" }, { headers });
    } catch {
        const correlationId = crypto.randomUUID();
        console.error(JSON.stringify({ event: "session.logout_failed", correlationId }));
        return Response.json({ errors: [{ message: "Sign-out is temporarily unavailable" }], correlationId }, { status: 503, headers });
    }
}

export const POST = outsideProxy(handlePost);
