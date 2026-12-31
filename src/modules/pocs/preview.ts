import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../identity";
import { DomainError, fail } from "../db";
import { sessionSecret } from "@/lib/secrets";
const claims = z.object({ pocId: z.string().uuid(), revision: z.number().int().positive(), userId: z.string().min(1), keyId: z.string().optional(), agentId: z.string().uuid().optional(), expires: z.number() }).strict();
// Only a verified, well-formed token may supply a recovery destination. It grants no access.
export class PreviewExpiredError extends DomainError {
    constructor(public preview: { pocId: string; revision: number }) {
        super("UNAUTHENTICATED", "Preview expired. Open it again from PACT.");
    }
}
function sign(body: string) {
    return createHmac("sha256", sessionSecret()).update(`pact-poc-preview-v1:${body}`).digest();
}
// Long enough to click through a prototype in its own window; reopening from PACT issues a fresh link.
export const PREVIEW_LIFETIME = 60 * 60_000;
export function previewToken(actor: Actor, pocId: string, revision: number) {
    const body = Buffer.from(JSON.stringify(claims.parse({ pocId, revision, userId: actor.userId, keyId: actor.keyId, agentId: actor.agentId, expires: Date.now() + PREVIEW_LIFETIME }))).toString("base64url");
    return `${body}.${sign(body).toString("base64url")}`;
}
export function readPreviewToken(token: string) {
    if (token.length > 2048) fail("UNAUTHENTICATED", "Invalid preview link");
    const [body, signature, extra] = token.split(".");
    const received = Buffer.from(signature ?? "", "base64url"), expected = sign(body ?? "");
    if (extra || received.length !== expected.length || !timingSafeEqual(received, expected)) fail("UNAUTHENTICATED", "Invalid preview link");
    let decoded: unknown;
    try { decoded = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { fail("UNAUTHENTICATED", "Invalid preview link"); }
    const parsed = claims.safeParse(decoded);
    if (!parsed.success) fail("UNAUTHENTICATED", "Invalid preview link");
    if (parsed.data.expires <= Date.now()) throw new PreviewExpiredError({ pocId: parsed.data.pocId, revision: parsed.data.revision });
    return { ...parsed.data, actor: { userId: parsed.data.userId, keyId: parsed.data.keyId, agentId: parsed.data.agentId, role: "reader", scopes: [], sectionScopes: [] } as Actor };
}
