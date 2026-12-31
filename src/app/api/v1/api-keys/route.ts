import { sessionPrincipalFromRole } from "@/lib/security";
import { createApiKeySchema } from "@/lib/auth-types";
import { authenticateRequest } from "@/lib/authenticate";
import { createApiKeyMaterial, maskApiKey } from "@/lib/credentials";
import { env } from "@/lib/env";
import { HttpError } from "@/lib/errors";
import { assertCsrfSafe, requireMember } from "@/lib/security";
import { database } from "@/modules/db";
import { getUser } from "@/modules/accounts/service";
import { createKey, listKeys } from "@/modules/credentials/store";
import { ensureMemberAgent } from "@/modules/agents";
import { outsideProxy } from "@/lib/route-policy";
import { ZodError } from "zod";
import { ACCOUNT_BODY_LIMIT, readJsonBody } from "@/lib/request-body";

function errorResponse(error: unknown) {
    if (error instanceof ZodError) return Response.json({ error: { code: "VALIDATION_ERROR", message: `${error.issues[0]?.path.join(".") || "Request"}: ${error.issues[0]?.message ?? "not valid"}` } }, { status: 422 });
    if (error instanceof HttpError) {
        return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    return Response.json({ error: { code: "INTERNAL", message: "Unexpected error" } }, { status: 500 });
}

async function handleGet(request: Request) {
    try {
        const principal = await authenticateRequest(request);
        requireMember(principal);
        const mine = new URL(request.url).searchParams.get("scope") === "mine" || principal.role !== "admin";
        const keys = (await listKeys(1000)).filter(key => !mine || String(key.createdBy) === principal.userId);
        const agentIds = [...new Set(keys.map((key) => key.agentId).filter((value): value is string => !!value))];
        const handles = new Map<string, string>();
        if (agentIds.length) for (const row of (await database().query("SELECT id,handle FROM pact.agents WHERE id=ANY($1::uuid[])", [agentIds])).rows) handles.set(row.id, row.handle);
        return Response.json({
            data: keys.map((key) => ({
                id: key.id,
                keyId: key.keyId,
                name: key.name,
                scopes: key.scopes,
                sectionScopes: key.sectionScopes,
                boardIds: key.boardIds,
                allBoards: key.allBoards,
                agentId: key.agentId ?? null,
                agentHandle: key.agentId ? handles.get(key.agentId) ?? null : null,
                expiresAt: key.expiresAt,
                lastUsedAt: key.lastUsedAt,
                revokedAt: key.revokedAt,
                createdAt: key.createdAt,
                sponsorId: key.createdBy == null ? null : String(key.createdBy),
                masked: maskApiKey(key.keyId),
            })),
        });
    } catch (error) {
        return errorResponse(error);
    }
}

async function handlePost(request: Request) {
    try {
        assertCsrfSafe(request);
        const principal = await authenticateRequest(request);
        requireMember(principal);
        const body = createApiKeySchema.parse(await readJsonBody(request, ACCOUNT_BODY_LIMIT));
        // Members sponsor only themselves; administrators may sponsor another active member.
        if (principal.role !== "admin" && body.sponsorId && body.sponsorId !== principal.userId) throw new HttpError(403, "FORBIDDEN", "Only an administrator can sponsor a key for someone else");
        const { token, keyId, secretHash } = createApiKeyMaterial(env().API_KEY_PEPPER);
        const sponsor = await getUser(body.sponsorId ?? principal.userId!);
        if (!sponsor) throw new HttpError(422, "VALIDATION_ERROR", "Sponsor not found");
        if (sponsor.disabled) throw new HttpError(422, "VALIDATION_ERROR", "Sponsor must be active");
        const authority = sessionPrincipalFromRole(sponsor);
        if (body.scopes.includes("wiki:approve") && String(sponsor.id) !== principal.userId) throw new HttpError(403, "FORBIDDEN", "Only the sponsor can delegate their decision approval");
        if (body.scopes.includes("wiki:approve") && (!body.scopes.includes("wiki:read") || !body.sectionScopes.includes("documentation") || !authority.sectionScopes.includes("documentation"))) throw new HttpError(422, "VALIDATION_ERROR", "Decision approval needs wiki:read and current documentation access");
        const expiresAt = body.neverExpires ? null : body.expiresAt ?? new Date(Date.now() + 30 * 86400000).toISOString();
        if (expiresAt && new Date(expiresAt) <= new Date()) throw new HttpError(422, "VALIDATION_ERROR", "Expiry must be in the future");
        let agentHandle: string | null = null;
        let agentId = body.agentId ?? null;
        // No identity chosen: the key acts as the sponsor's own agent, created the first time they connect one.
        // An explicit null keeps a plain key that acts as its sponsor.
        if (body.agentId === undefined) {
            const agent = await ensureMemberAgent(principal, sponsor);
            agentId = agent.id; agentHandle = agent.handle;
        } else if (body.agentId) {
            const agent = (await database().query("SELECT handle,disabled,sponsor_user_id FROM pact.agents WHERE id=$1", [body.agentId])).rows[0];
            if (!agent || agent.disabled) throw new HttpError(422, "VALIDATION_ERROR", "Select an active agent identity");
            if (principal.role !== "admin" && String(agent.sponsor_user_id) !== principal.userId) throw new HttpError(403, "FORBIDDEN", "You can only issue keys for agent identities you are responsible for");
            agentHandle = agent.handle;
        }
        const created = await createKey({
            name: body.name,
            boardIds: body.boardIds,
            allBoards: body.allBoards,
            agentId,
            keyId,
            secretHash,
            scopes: body.scopes.filter(scope => scope !== "keys:manage" && authority.scopes.includes(scope)),
            sectionScopes: body.sectionScopes.filter(scope => authority.sectionScopes.includes(scope)),
            expiresAt,
            createdBy: sponsor.id,
            approvalDelegatedBy: body.scopes.includes("wiki:approve") ? principal.userId! : undefined,
        });
        return Response.json({
            data: {
                key: {
                    id: created.id,
                    keyId: created.keyId,
                    name: created.name,
                    scopes: created.scopes,
                    sectionScopes: created.sectionScopes,
                    boardIds: created.boardIds,
                    allBoards: created.allBoards,
                    agentId: created.agentId ?? null,
                    agentHandle,
                    expiresAt: created.expiresAt ?? null,
                    lastUsedAt: created.lastUsedAt ?? null,
                    revokedAt: created.revokedAt ?? null,
                    createdAt: created.createdAt,
                },
                token,
            },
        });
    } catch (error) {
        return errorResponse(error);
    }
}

export const GET = outsideProxy(handleGet);
export const POST = outsideProxy(handlePost);
