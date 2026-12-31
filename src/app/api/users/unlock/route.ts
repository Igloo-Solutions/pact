import { unlockAccount } from "@/modules/accounts/sessions";
import { errorsResponse, noStore, readJson, requireAdminSession } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertOwnOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

/** Let a member who is held back after wrong passwords try again at once. Administrators only. */
async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertOwnOrigin(request.headers);
        await requireAdminSession(request);
        const body = await readJson(request);
        await unlockAccount(body.email);
        return Response.json({ message: "Success" }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const POST = outsideProxy(handlePost);
