import { verifyApiKeySecret, parseApiKeyBearer } from "./credentials";
import { env } from "./env";
import { roleScopes, roleSectionScopes } from "./auth-types";
import type { Principal } from "./security";
import { sessionPrincipalFromRole } from "./security";
import { database } from "@/modules/db";
import { loadUserById, sessionFromHeaders } from "@/modules/accounts/sessions";
import { findActiveKey, touchKey, type StoredKey } from "@/modules/credentials/store";

/** Who is calling: an agent key (bearer) or a browser session (cookie). Keys are intersected with their
 *  sponsor's current authority; disabled sponsors, disabled agents, expired and revoked keys get nothing. */
export async function authenticateRequest(request: Request): Promise<Principal | null> {
    const authorization = request.headers.get("authorization");
    const bearer = parseApiKeyBearer(authorization);
    if (bearer) {
        const key = await findActiveKey(bearer.keyId);
        if (!key) return null;
        if (key.expiresAt && new Date(key.expiresAt) <= new Date()) return null;
        const pepper = env().API_KEY_PEPPER;
        if (!verifyApiKeySecret(bearer.secret, key.secretHash, pepper)) return null;
        const principal = await principalFromKey(key);
        if (!principal) return null;
        // Concurrent authentication must only touch telemetry, never the key's authorization configuration.
        try {
            await touchKey(key.id);
        } catch {
            console.warn("API key last-used timestamp could not be recorded");
        }
        return principal;
    }

    const session = await sessionFromHeaders(request.headers);
    if (!session || session.user.disabled) return null;
    return sessionPrincipalFromRole({ id: session.user.id, role: session.user.role, sectionScopes: [...session.user.sectionScopes] });
}

/** The principal a stored, unrevoked key acts as, without its secret: what the key could do if it called now.
 *  Expired keys, keys whose sponsor is disabled and keys acting as a disabled agent give null. Agent messaging uses
 *  this to ask whether a receiving agent's key could read the item a message is about. */
export async function principalFromKey(key: StoredKey): Promise<Principal | null> {
    if (key.revokedAt) return null;
    if (key.expiresAt && new Date(key.expiresAt) <= new Date()) return null;
    if (!key.createdBy) return null;
    const createdBy = await loadUserById(database(), key.createdBy).catch(() => null);
    if (!createdBy || createdBy.disabled) return null;
    const sponsor = sessionPrincipalFromRole(createdBy);
    let agentId: string | undefined;
    if (key.agentId) {
        const agent = (await database().query("SELECT disabled FROM pact.agents WHERE id=$1", [key.agentId])).rows[0];
        if (!agent || agent.disabled) return null;
        agentId = key.agentId;
    }
    return {
        userId: String(createdBy.id),
        keyId: key.keyId,
        agentId,
        role: sponsor.role,
        scopes: key.scopes.filter(scope => scope !== "keys:manage" && sponsor.scopes.includes(scope)),
        sectionScopes: key.sectionScopes.filter(scope => sponsor.sectionScopes.includes(scope)),
    };
}

export function defaultEditorPrincipal(): Principal {
    return {
        role: "editor",
        scopes: ["wiki:read", "wiki:write"],
        sectionScopes: ["product-workflows", "documentation"],
    };
}

export function defaultAdminPrincipal(): Principal {
    return {
        role: "admin",
        scopes: roleScopes.admin,
        sectionScopes: roleSectionScopes.admin,
    };
}
