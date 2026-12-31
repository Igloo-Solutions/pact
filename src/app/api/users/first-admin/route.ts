import { createFirstAdmin } from "@/modules/accounts/service";
import { login } from "@/modules/accounts/sessions";
import { rateLimit } from "@/modules/rate-limit";
import { callerFrom, errorsResponse, noStore, readJson, signedIn } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertNotForeignOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

/** Create the first administrator on an empty installation and sign them in. Refused once accounts exist. */
async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertNotForeignOrigin(request.headers);
        const body = await readJson(request);
        await rateLimit({ userId: "first-admin", role: "reader", scopes: [], sectionScopes: [] });
        const user = await createFirstAdmin(String(body.email ?? ""), typeof body.password === "string" ? body.password : "");
        return signedIn(headers, await login(user.email, body.password, callerFrom(request)), "Administrator created", 201);
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const POST = outsideProxy(handlePost);
