import { parseApiKeyBearer } from "./credentials";
import type { SectionScope, UserRole, WikiScope } from "./auth-types";
import { roleScopes, roleSectionScopes } from "./auth-types";
import { HttpError } from "./errors";
import type { AccessResult } from "./errors";

export interface Principal {
    userId?: string;
    keyId?: string;
    /** Durable agent identity an API key acts as; absent for human sessions and plain keys. */
    agentId?: string;
    role: UserRole;
    scopes: readonly WikiScope[];
    sectionScopes: readonly SectionScope[];
}

export function requireScope(principal: Principal | null, scope: WikiScope): asserts principal is Principal {
    if (!principal) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
    if (!principal.scopes.includes(scope)) {
        throw new HttpError(403, "FORBIDDEN", `Missing scope: ${scope}`);
    }
}

export function requireAdmin(principal: Principal | null): asserts principal is Principal {
    if (!principal) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
    if (principal.role !== "admin" || principal.keyId) {
        throw new HttpError(403, "FORBIDDEN", "An interactive administrator session is required");
    }
}

/** An interactive member session of any role: keys never manage keys, and disabled members never reach here. */
export function requireMember(principal: Principal | null): asserts principal is Principal {
    if (!principal) throw new HttpError(401, "UNAUTHORIZED", "Authentication required");
    if (principal.keyId || !principal.userId) throw new HttpError(403, "FORBIDDEN", "An interactive session is required");
}

export function assertCsrfSafe(request: Pick<Request, "headers">): void {
    if (parseApiKeyBearer(request.headers.get("authorization"))) return;
    assertOwnOrigin(request.headers);
}

/** The request names this site as its origin. For routes that only a browser session uses, where a bearer
 *  header must not stand in for it. */
export function assertOwnOrigin(headers: Headers): void {
    // A sandboxed frame sends the word "null", which is no origin at all.
    const origin = URL.parse(headers.get("origin") ?? "");
    const expected = process.env.WIKI_PUBLIC_ORIGIN ?? process.env.PAYLOAD_PUBLIC_SERVER_URL;
    if (expected) {
        if (origin?.origin !== new URL(expected).origin) throw new HttpError(403, "CSRF_REJECTED", "Mutation origin did not match WIKI_PUBLIC_ORIGIN");
        return;
    }
    const host = headers.get("x-forwarded-host") ?? headers.get("host");
    if (!origin || !host || origin.host !== host) throw new HttpError(403, "CSRF_REJECTED", "Mutation origin did not match");
}

/** For sign-in and recovery, before there is a session to protect: another site must not be able to sign a
 *  browser into an account of its choosing. Browsers name the origin of every such request, so one that names
 *  none is a script, which has nobody's cookies to misuse. */
export function assertNotForeignOrigin(headers: Headers): void {
    if (headers.has("origin")) {
        try { assertOwnOrigin(headers); } catch (error) {
            // Most often this is a person who opened the workspace at another of its addresses, so say which one works.
            const expected = process.env.WIKI_PUBLIC_ORIGIN ?? process.env.PAYLOAD_PUBLIC_SERVER_URL;
            if (!expected || !(error instanceof HttpError)) throw error;
            throw new HttpError(error.status, error.code, `Open this workspace at ${new URL(expected).origin} and try again.`);
        }
    } else if (headers.get("sec-fetch-site") === "cross-site") throw new HttpError(403, "CSRF_REJECTED", "Mutation origin did not match");
}

export function checkSectionAccess(principal: Principal | null, section: SectionScope): AccessResult {
    if (!principal) {
        return {
            allowed: false,
            code: "SCOPE_FORBIDDEN",
            message: "Authentication required",
            requiredRole: "editor or admin",
            section,
            ownerHint: "Mint an API key at /admin/mcp or sign in as admin",
        };
    }
    if (principal.role === "admin" && !principal.keyId) return { allowed: true };
    const allowedSections = principal.keyId || principal.sectionScopes.length > 0
        ? principal.sectionScopes
        : roleSectionScopes[principal.role];
    if (!allowedSections.includes(section)) {
        return {
            allowed: false,
            code: "SECTION_FORBIDDEN",
            message: `You do not have access to section "${section}"`,
            requiredRole: "admin",
            section,
            ownerHint: "Contact an admin to publish in this section",
        };
    }
    return { allowed: true };
}

export function sessionPrincipalFromRole(user: {
    id: string | number;
    role?: string | null;
    sectionScopes?: SectionScope[] | null;
}): Principal {
    const role = (user.role ?? "reader") as UserRole;
    return {
        userId: String(user.id),
        role,
        scopes: roleScopes[role],
        sectionScopes: user.sectionScopes?.length ? user.sectionScopes : roleSectionScopes[role],
    };
}
