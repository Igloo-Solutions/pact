import { sessionFromHeaders } from "@/modules/accounts/sessions";
import { errorsResponse, noStore, userDoc } from "../http";
import { outsideProxy } from "@/lib/route-policy";

export const dynamic = "force-dynamic";

/** The signed-in member, or `user: null` for an anonymous, expired or revoked session. */
async function handleGet(request: Request) {
    const headers = noStore();
    try {
        const session = await sessionFromHeaders(request.headers);
        if (!session || session.user.disabled) return Response.json({ user: null }, { headers });
        return Response.json({ user: { ...userDoc(session.user), _strategy: "local-jwt" }, collection: "users", strategy: "local-jwt", exp: session.exp }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const GET = outsideProxy(handleGet);
