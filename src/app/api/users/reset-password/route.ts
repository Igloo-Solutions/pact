import { completePasswordReset } from "@/modules/accounts/sessions";
import { rateLimit } from "@/modules/rate-limit";
import { errorsResponse, noStore, readJson, signedIn } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertNotForeignOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

/** Complete password recovery with the emailed token. The member is signed in here and signed out everywhere else. */
async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertNotForeignOrigin(request.headers);
        const body = await readJson(request);
        await rateLimit({ userId: `reset:${typeof body.token === "string" ? body.token.slice(0, 8) : "anonymous"}`, role: "reader", scopes: [], sectionScopes: [] });
        return signedIn(headers, await completePasswordReset(body.token, body.password), "Password reset successfully.");
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const POST = outsideProxy(handlePost);
