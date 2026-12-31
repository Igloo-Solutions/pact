import { HttpError } from "@/lib/errors";
import { deleteUser, getUser, updateUser } from "@/modules/accounts/service";
import { errorsResponse, noStore, readJson, requireAdminSession, requireSession, userDoc } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertOwnOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

const RESERVED = new Set(["me", "login", "logout", "refresh-token", "forgot-password", "reset-password", "unlock"]);

/** One member: administrators read anyone, a member reads themselves. */
async function handleGet(request: Request, context: Context) {
    const headers = noStore();
    try {
        const { id } = await context.params;
        if (RESERVED.has(id)) throw new HttpError(404, "NOT_FOUND", "Not Found");
        const session = await requireSession(request);
        if (session.user.role !== "admin" && String(session.user.id) !== id) throw new HttpError(403, "FORBIDDEN", "You are not allowed to perform this action.");
        const user = await getUser(id);
        if (!user) throw new HttpError(404, "NOT_FOUND", "Not Found");
        return Response.json(userDoc(user), { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

/** Update a member. Role, section scopes and the disabled flag are administrator-only; a write from
 *  anyone else that carries them is refused whole with 403 and the session stays as it was. */
async function handlePatch(request: Request, context: Context) {
    const headers = noStore();
    try {
        const { id } = await context.params;
        if (RESERVED.has(id)) throw new HttpError(404, "NOT_FOUND", "Not Found");
        assertOwnOrigin(request.headers);
        const session = await requireSession(request);
        const updated = await updateUser(id, await readJson(request), session.user, session.sid);
        return Response.json({ message: "Updated successfully.", doc: userDoc(updated) }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

async function handleDelete(request: Request, context: Context) {
    const headers = noStore();
    try {
        const { id } = await context.params;
        if (RESERVED.has(id)) throw new HttpError(404, "NOT_FOUND", "Not Found");
        assertOwnOrigin(request.headers);
        await requireAdminSession(request);
        const deleted = await deleteUser(id);
        return Response.json({ message: "Deleted successfully.", doc: userDoc(deleted) }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const GET = outsideProxy(handleGet);
export const PATCH = outsideProxy(handlePatch);
export const DELETE = outsideProxy(handleDelete);
