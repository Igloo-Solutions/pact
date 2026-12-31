import { createUser, listUsers } from "@/modules/accounts/service";
import { errorsResponse, noStore, readJson, requireAdminSession, userDoc } from "./http";
import { outsideProxy } from "@/lib/route-policy";
import { assertOwnOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

/** Members: administrators list and create accounts. */
async function handleGet(request: Request) {
    const headers = noStore();
    try {
        await requireAdminSession(request);
        const url = new URL(request.url);
        const page = await listUsers({ limit: Number(url.searchParams.get("limit") ?? 100), page: Number(url.searchParams.get("page") ?? 1) });
        return Response.json({ ...page, docs: page.docs.map(userDoc) }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertOwnOrigin(request.headers);
        await requireAdminSession(request);
        const created = await createUser(await readJson(request));
        return Response.json({ message: "User successfully created.", doc: userDoc(created) }, { status: 201, headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const GET = outsideProxy(handleGet);
export const POST = outsideProxy(handlePost);
