import { assertOwnOrigin } from "@/lib/security";
import { renewSession, sessionFromHeaders } from "@/modules/accounts/sessions";
import { deviceCookie, sessionCookie } from "@/modules/accounts/tokens";
import { callerFrom, userDoc } from "../http";
import { outsideProxy } from "@/lib/route-policy";

export const dynamic = "force-dynamic";

/** Renew only the existing session. The conditional row update cannot recreate a logged-out session:
 *  a concurrent logout either removes it afterward or makes this update affect zero rows. */
async function handlePost(request: Request) {
    const headers = new Headers({ "Cache-Control": "no-store" });
    try {
        assertOwnOrigin(request.headers);
    } catch {
        return Response.json({ errors: [{ message: "Session renewal requires this site's origin" }] }, { status: 403, headers });
    }
    try {
        const session = await sessionFromHeaders(request.headers);
        if (!session || session.user.disabled) return Response.json({ errors: [{ message: "Session unavailable" }] }, { status: 403, headers });
        const renewed = await renewSession(session, callerFrom(request).device);
        if (!renewed) return Response.json({ errors: [{ message: "Session unavailable" }] }, { status: 403, headers });
        headers.append("Set-Cookie", sessionCookie(renewed.token, renewed.exp));
        if (renewed.device) headers.append("Set-Cookie", deviceCookie(renewed.device));
        return Response.json({ message: "Token refreshed successfully", exp: renewed.exp, user: { ...userDoc(session.user), _strategy: "local-jwt" } }, { headers });
    } catch {
        const correlationId = crypto.randomUUID();
        console.error(JSON.stringify({ event: "session.refresh_failed", correlationId }));
        return Response.json({ errors: [{ message: "Session renewal is temporarily unavailable" }], correlationId }, { status: 503, headers });
    }
}

export const POST = outsideProxy(handlePost);
