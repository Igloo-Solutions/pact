import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sessionSecret } from "@/lib/secrets";

/** Browser sessions are HS256 JSON Web Tokens in an HTTP-only cookie. The cookie name, the
 *  claim set and the key derivation (SHA-256 of the configured secret, first 32 hex characters)
 *  are the ones the previous authentication layer used, so a session issued before the Payload
 *  removal verifies after it as long as the secret is unchanged. */
export const SESSION_COOKIE = "payload-token";
export const SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** However often a session is renewed, it ends this long after sign-in, so a copied cookie does not last forever. */
export const SESSION_MAX_DAYS = 90;
/** Marks a browser that has signed in before; see `attempts.ts`. It grants nothing by itself. */
export const DEVICE_COOKIE = "pact-device";
const DEVICE_LIFETIME_SECONDS = 365 * 24 * 60 * 60;

export type SessionClaims = { id: number; collection: "users"; email: string; sid: string; iat: number; exp: number };

function signingKey(): Buffer {
    return Buffer.from(createHash("sha256").update(sessionSecret()).digest("hex").slice(0, 32), "utf8");
}
const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

export function signSessionToken(claims: { id: number; email: string; sid: string }, now = Date.now(), exp = Math.floor(now / 1000) + SESSION_LIFETIME_SECONDS): { token: string; exp: number } {
    const iat = Math.floor(now / 1000);
    const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = base64url(JSON.stringify({ id: claims.id, collection: "users", email: claims.email, sid: claims.sid, iat, exp }));
    const signature = createHmac("sha256", signingKey()).update(`${header}.${body}`).digest("base64url");
    return { token: `${header}.${body}.${signature}`, exp };
}

export function verifySessionToken(token: string, now = Date.now()): SessionClaims | null {
    if (typeof token !== "string" || token.length > 4096) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts;
    let alg: unknown;
    try { alg = (JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { alg?: unknown }).alg; } catch { return null; }
    if (alg !== "HS256") return null;
    const expected = createHmac("sha256", signingKey()).update(`${header}.${body}`).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
    let claims: Partial<SessionClaims>;
    try { claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
    if (claims.collection !== "users" || typeof claims.id !== "number" || typeof claims.sid !== "string" || typeof claims.exp !== "number") return null;
    if (claims.exp * 1000 <= now) return null;
    return { id: claims.id, collection: "users", email: String(claims.email ?? ""), sid: claims.sid, iat: Number(claims.iat ?? 0), exp: claims.exp };
}

function secureCookies(): boolean {
    const origin = process.env.WIKI_PUBLIC_ORIGIN ?? process.env.PAYLOAD_PUBLIC_SERVER_URL;
    try { return !!origin && new URL(origin).protocol === "https:"; } catch { return false; }
}

function setCookie(name: string, value: string, expires: number): string {
    const attributes = [`${name}=${value}`, `Expires=${new Date(expires).toUTCString()}`, "Path=/", "HttpOnly", "SameSite=Lax"];
    if (secureCookies()) attributes.push("Secure");
    return attributes.join("; ");
}
export const sessionCookie = (token: string, exp: number) => setCookie(SESSION_COOKIE, token, exp * 1000);
export const expiredSessionCookie = () => setCookie(SESSION_COOKIE, "", Date.now() - 1000);
export const deviceCookie = (token: string) => setCookie(DEVICE_COOKIE, token, Date.now() + DEVICE_LIFETIME_SECONDS * 1000);

/** The session token travels in the cookie; the earlier `Authorization: JWT <token>` header form stays accepted. */
export function tokenFromHeaders(headers: Headers): string | null {
    const authorization = headers.get("authorization");
    if (authorization?.startsWith("JWT ")) return authorization.slice(4).trim() || null;
    return cookieFromHeaders(headers, SESSION_COOKIE);
}

export function cookieFromHeaders(headers: Headers, name: string): string | null {
    for (const pair of (headers.get("cookie") ?? "").split(/; */)) {
        const separator = pair.indexOf("=");
        if (separator === -1) continue;
        if (pair.slice(0, separator) !== name) continue;
        try { return decodeURIComponent(pair.slice(separator + 1)) || null; } catch { return null; }
    }
    return null;
}
