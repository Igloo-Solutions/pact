import { login } from "@/modules/accounts/sessions";
import { callerFrom, errorsResponse, noStore, readJson, signedIn } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertNotForeignOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

/** Sign in with email and password. Repeated wrong passwords hold back the browser or address they come from. */
async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertNotForeignOrigin(request.headers);
        const body = await readJson(request);
        return signedIn(headers, await login(body.email, body.password, callerFrom(request)), "Auth Passed");
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const POST = outsideProxy(handlePost);
