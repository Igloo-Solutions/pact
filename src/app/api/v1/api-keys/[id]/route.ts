import { authenticateRequest } from "@/lib/authenticate";
import { HttpError } from "@/lib/errors";
import { database, DomainError } from "@/modules/db";
import { operationError } from "@/modules/operations";
import { assertCsrfSafe, requireMember } from "@/lib/security";
import { updateApiKeySchema, updateApiKeyApprovalSchema } from "@/lib/auth-types";
import { updateKey, updateKeyApproval } from "@/modules/credentials/store";
import { ZodError } from "zod";
import { outsideProxy } from "@/lib/route-policy";
import { ACCOUNT_BODY_LIMIT, readJsonBody } from "@/lib/request-body";

function errorResponse(error: unknown) {
    if (error instanceof DomainError) {
        const detail = operationError(error);
        return Response.json({ error: detail }, { status: detail.code === "UNAUTHENTICATED" ? 401 : detail.code === "FORBIDDEN" ? 403 : 422 });
    }
    if (error instanceof HttpError) {
        return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    return Response.json({ error: { code: "INTERNAL", message: "Unexpected error" } }, { status: 500 });
}

/** Rename a key, move its end date or change what it can reach, without replacing its secret. */
async function handlePatch(request: Request, context: { params: Promise<{ id: string }> }) {
    try {
        assertCsrfSafe(request);
        const principal = await authenticateRequest(request);
        requireMember(principal);
        const { id } = await context.params;
        if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) {
            return Response.json({ error: { code: "NOT_FOUND", message: "Key not found" } }, { status: 404 });
        }
        const body = updateApiKeyApprovalSchema.or(updateApiKeySchema).parse(await readJsonBody(request, ACCOUNT_BODY_LIMIT));
        if ("approvalEnabled" in body) {
            const updated = await updateKeyApproval(Number(id), body.approvalEnabled, principal);
            if (!updated) return Response.json({ error: { code: "NOT_FOUND", message: "Key not found" } }, { status: 404 });
            return Response.json({ data: { id: String(updated.id), scopes: updated.scopes } });
        }
        const updated = await updateKey(Number(id), body, principal);
        if (!updated) return Response.json({ error: { code: "NOT_FOUND", message: "Key not found" } }, { status: 404 });
        return Response.json({ data: { id: String(updated.id), name: updated.name, scopes: updated.scopes, sectionScopes: updated.sectionScopes, boardIds: updated.boardIds, allBoards: updated.allBoards, expiresAt: updated.expiresAt } });
    } catch (error) {
        if (error instanceof ZodError) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Send name, scopes, sectionScopes, boardIds with allBoards, expiresAt or neverExpires; or approvalEnabled on its own" } }, { status: 422 });
        return errorResponse(error);
    }
}

async function handleDelete(_request: Request, context: { params: Promise<{ id: string }> }) {
    try {
        assertCsrfSafe(_request);
        const principal = await authenticateRequest(_request);
        requireMember(principal);
        const { id } = await context.params;
        if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) {
            return Response.json({ error: { code: "NOT_FOUND", message: "Key not found" } }, { status: 404 });
        }
        // Await the committed scalar update; revocation must not rewrite grant
        // arrays or report success before its transaction is visible to readers.
        // A member revokes their own keys; an administrator revokes any key.
        const owner = (await database().query("SELECT created_by_id FROM public.api_keys WHERE id=$1", [id])).rows[0];
        if (owner && principal.role !== "admin" && String(owner.created_by_id) !== principal.userId) return Response.json({ error: { code: "FORBIDDEN", message: "Only the key's sponsor or an administrator can revoke it" } }, { status: 403 });
        const revoked = await database().query("UPDATE public.api_keys SET revoked_at=COALESCE(revoked_at,now()),updated_at=now() WHERE id=$1 RETURNING id", [id]);
        if (!revoked.rowCount) return Response.json({ error: { code: "NOT_FOUND", message: "Key not found" } }, { status: 404 });
        return new Response(null, { status: 204 });
    } catch (error) {
        return errorResponse(error);
    }
}

export const PATCH = outsideProxy(handlePatch);
export const DELETE = outsideProxy(handleDelete);
