import { z } from "zod";
import { HttpError } from "@/lib/errors";
import { publicOrigin } from "@/lib/env";
import { assertCsrfSafe } from "@/lib/security";
import { DomainError } from "@/modules/db";
import { errorStatus } from "@/modules/operations";
import { sessionFromHeaders, beginPasswordReset } from "@/modules/accounts/sessions";
import { createUser, deleteUser, getUser, listUsers, lockStates, updateUser, userReferences } from "@/modules/accounts/service";
import { unlockAccount as unlock } from "@/modules/accounts/sessions";
import { GLOBALS, findGlobal, updateGlobal } from "@/modules/site-globals/repository";
import { outsideProxy } from "@/lib/route-policy";
import { readJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

/** Administration operations for PACT's own admin pages: members and the presentation globals.
 *  Interactive administrator sessions only. These are deliberately not MCP tools: keys never
 *  administer members. */
const globalSlug = z.string().refine(slug => slug in GLOBALS, "Unknown global");
const documentId = z.union([z.number().int().positive(), z.string().regex(/^\d{1,10}$/)]);
const data = z.record(z.string(),z.unknown());

type Admin = { id: number; role: string; sid: string };
const operations: Record<string, (input: unknown, admin: Admin) => Promise<unknown>> = {
    "globals.get": async input => {
        const args = z.object({ global: globalSlug }).strict().parse(input);
        return { doc: await findGlobal(args.global), schema: GLOBALS[args.global] };
    },
    "globals.save": async input => {
        const args = z.object({ global: globalSlug, data }).strict().parse(input);
        const payload = { ...args.data }; delete payload.id; delete payload.createdAt; delete payload.updatedAt; delete payload.globalType;
        return updateGlobal(args.global, payload);
    },
    "members.list": async input => {
        const args = z.object({ page: z.number().int().min(1).default(1), limit: z.number().int().min(1).max(500).default(200) }).strict().parse(input ?? {});
        const page = await listUsers(args);
        const locks = await lockStates(page.docs);
        return { ...page, docs: page.docs.map(user => ({ ...user, ...locks.get(user.email.toLowerCase()) })) };
    },
    "members.create": async input => createUser(input),
    "members.update": async (input, admin) => {
        const args = z.object({ id: documentId, data }).strict().parse(input);
        const actor = await getUser(admin.id);
        if (!actor) throw new HttpError(401, "UNAUTHORIZED", "Session unavailable");
        return updateUser(args.id, args.data, actor, admin.sid);
    },
    "members.delete": async (input, admin) => {
        const args = z.object({ id: documentId, confirmEmail: z.string() }).strict().parse(input);
        const user = await getUser(args.id);
        if (!user) throw new HttpError(404, "NOT_FOUND", "Member not found");
        if (user.email !== args.confirmEmail.trim().toLowerCase()) throw new HttpError(400, "VALIDATION_ERROR", "Type the member's email to confirm deletion");
        if (user.id === admin.id) throw new HttpError(400, "VALIDATION_ERROR", "You cannot delete your own account while signed in");
        return deleteUser(args.id);
    },
    "members.references": async input => {
        const args = z.object({ id: documentId }).strict().parse(input);
        return userReferences(args.id);
    },
    "members.unlock": async input => {
        const args = z.object({ email: z.string().email() }).strict().parse(input);
        return { unlocked: await unlock(args.email) };
    },
    /** Issue a recovery link for a member when email delivery is not configured. The link is shown once to the
     *  administrator, who passes it on privately; it is not stored, logged or emailed by this operation. */
    "members.reset_link": async (input, admin) => {
        const args = z.object({ id: documentId }).strict().parse(input);
        const user = await getUser(args.id);
        if (!user) throw new HttpError(404, "NOT_FOUND", "Member not found");
        // Your own password takes the current one (see updateUser), and this link would be a way around that.
        if (String(user.id) === String(admin.id)) throw new HttpError(400, "VALIDATION_ERROR", "You cannot issue a recovery link for yourself. Edit your own account to change your password, or ask another administrator for a link");
        if (user.disabled) throw new HttpError(400, "VALIDATION_ERROR", "Enable the account before issuing a recovery link");
        const reset = await beginPasswordReset(user.email);
        if (!reset) throw new HttpError(404, "NOT_FOUND", "Member not found");
        return { link: `${publicOrigin()}/admin/reset/${reset.token}`, expiresInMinutes: 60 };
    },
};

function errorResponse(error: unknown): Response {
    const headers = { "Cache-Control": "no-store" };
    if (error instanceof HttpError) return Response.json({ error: { code: error.code, message: error.message, ...(error.field ? { details: { field: error.field } } : {}) } }, { status: error.status, headers });
    if (error instanceof DomainError) return Response.json({ error: { code: error.code, message: error.message, details: error.details } }, { status: errorStatus[error.code] ?? 400, headers });
    if (error instanceof z.ZodError) return Response.json({ error: { code: "VALIDATION_ERROR", message: error.issues[0]?.message ?? "Correct the invalid fields", details: error.flatten() } }, { status: 422, headers });
    if (error instanceof SyntaxError) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Request must contain valid JSON" } }, { status: 400, headers });
    const correlationId = crypto.randomUUID();
    console.error(JSON.stringify({ event: "admin.operation_failed", correlationId, category: error && typeof error === "object" && "code" in error ? "database" : "unexpected" }));
    return Response.json({ error: { code: "DEPENDENCY_UNAVAILABLE", message: "Operation unavailable", correlationId } }, { status: 503, headers });
}

async function handlePost(request: Request) {
    try {
        assertCsrfSafe(request);
        const session = await sessionFromHeaders(request.headers);
        if (!session || session.user.disabled) throw new HttpError(401, "UNAUTHORIZED", "Sign in to continue");
        if (session.user.role !== "admin") throw new HttpError(403, "FORBIDDEN", "Administrator session required");
        const body = z.object({ operation: z.string(), input: z.unknown().optional() }).parse(await readJsonBody(request));
        const handler = operations[body.operation];
        if (!handler) throw new HttpError(404, "NOT_FOUND", "Unknown administration operation");
        return Response.json({ data: await handler(body.input ?? {}, { id: session.user.id, role: session.user.role, sid: session.sid }) }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        return errorResponse(error);
    }
}

export const POST = outsideProxy(handlePost);
