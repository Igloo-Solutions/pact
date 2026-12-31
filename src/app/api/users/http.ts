import { HttpError } from "@/lib/errors";
import { DomainError } from "@/modules/db";
import { errorStatus } from "@/modules/operations";
import { callerAddress, type Caller } from "@/modules/accounts/attempts";
import { sessionFromHeaders, type AuthenticatedSession, type LoginResult, type SessionUser } from "@/modules/accounts/sessions";
import { DEVICE_COOKIE, cookieFromHeaders, deviceCookie, sessionCookie } from "@/modules/accounts/tokens";
import { ACCOUNT_BODY_LIMIT, readBoundedBody, RequestTooLargeError } from "@/lib/request-body";

/** Shared shape for the account endpoints under /api/users. Responses keep the field names browser
 *  code and scripts already read (`user`, `doc`, `docs`, `errors[].message`). */
export const noStore = () => new Headers({ "Cache-Control": "no-store" });

export function errorsResponse(error: unknown, headers = noStore()): Response {
    if (error instanceof HttpError) return Response.json({ errors: [{ message: error.message }] }, { status: error.status, headers });
    if (error instanceof DomainError) return Response.json({ errors: [{ message: error.message }] }, { status: errorStatus[error.code] ?? 400, headers });
    if (error instanceof SyntaxError) return Response.json({ errors: [{ message: "Request must contain valid JSON" }] }, { status: 400, headers });
    const correlationId = crypto.randomUUID();
    console.error(JSON.stringify({ event: "accounts.request_failed", correlationId }));
    return Response.json({ errors: [{ message: "The request could not be completed" }], correlationId }, { status: 503, headers });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
    let text: string;
    try { text = await readBoundedBody(request, ACCOUNT_BODY_LIMIT); }
    catch (error) { if (error instanceof RequestTooLargeError) throw new HttpError(413, "VALIDATION_ERROR", `Request bodies are limited to ${ACCOUNT_BODY_LIMIT} bytes`); throw error; }
    if (!text.trim()) return {};
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "VALIDATION_ERROR", "Request body must be a JSON object");
    return parsed as Record<string, unknown>;
}

export async function requireSession(request: Request): Promise<AuthenticatedSession> {
    const session = await sessionFromHeaders(request.headers);
    if (!session || session.user.disabled) throw new HttpError(401, "UNAUTHORIZED", "You are not allowed to perform this action.");
    return session;
}

export async function requireAdminSession(request: Request): Promise<AuthenticatedSession> {
    const session = await requireSession(request);
    if (session.user.role !== "admin") throw new HttpError(403, "FORBIDDEN", "You are not allowed to perform this action.");
    return session;
}

/** Where a sign-in comes from, for the limits in `accounts/attempts.ts`. */
export const callerFrom = (request: Request): Caller => ({ address: callerAddress(request.headers), device: cookieFromHeaders(request.headers, DEVICE_COOKIE) });

/** Sign the browser in. The session token goes in its HTTP-only cookie and nowhere else, so page scripts never see it. */
export function signedIn(headers: Headers, session: LoginResult, message: string, status = 200): Response {
    headers.append("Set-Cookie", sessionCookie(session.token, session.exp));
    headers.append("Set-Cookie", deviceCookie(session.device));
    return Response.json({ message, user: userDoc(session.user), exp: session.exp }, { status, headers });
}

export const userDoc = (user: SessionUser) => ({ ...user, collection: "users" as const });
