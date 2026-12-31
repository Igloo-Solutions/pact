import { authenticateRequest } from "@/lib/authenticate";
import { assertCsrfSafe } from "@/lib/security";
import { operationError, errorStatus } from "../operations";
import { rateLimit } from "../rate-limit";
import { fail } from "../db";
export const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
export async function transferActor(request: Request, write = false) {
    if (write) assertCsrfSafe(request);
    const actor = await authenticateRequest(request);
    if (!actor) fail("UNAUTHENTICATED", "Sign in to continue");
    await rateLimit(actor); return actor;
}
export function transferError(error: unknown) {
    const result = operationError(error);
    return Response.json({ error: result }, { status: errorStatus[result.code] ?? 503, headers: privateHeaders });
}
