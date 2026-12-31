import { HttpError } from "./errors";

/** Request body limits. These routes run outside `src/proxy.ts`, so nothing has read the body before
 *  them: a declared length over the limit is refused unread, and the stream is cut off at the limit. */
export const JSON_BODY_LIMIT = 1100000;
/** Account requests, most of them unauthenticated: credentials, a profile and a 40,000-character avatar. */
export const ACCOUNT_BODY_LIMIT = 64 * 1024;

export class RequestTooLargeError extends Error {
    constructor() { super("REQUEST_TOO_LARGE"); this.name = "RequestTooLargeError"; }
}

/** True when the request declares a body longer than `limit`. */
export function declaresMoreThan(request: Request, limit: number) {
    const declared = request.headers.get("content-length");
    return declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > limit;
}

/** The body's bytes, or RequestTooLargeError when it declares or streams more than `limit`. */
export async function readBoundedBytes(request: Request, limit: number): Promise<Buffer> {
    if (declaresMoreThan(request, limit)) throw new RequestTooLargeError();
    const reader = request.body?.getReader(); if (!reader) return Buffer.alloc(0);
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
        const chunk = await reader.read(); if (chunk.done) break;
        size += chunk.value.length;
        if (size > limit) { void reader.cancel().catch(() => undefined); throw new RequestTooLargeError(); }
        chunks.push(chunk.value);
    }
    return Buffer.concat(chunks);
}

export async function readBoundedBody(request: Request, limit = JSON_BODY_LIMIT) {
    return (await readBoundedBytes(request, limit)).toString("utf8");
}

/** Parsed JSON, or HttpError 413 past `limit`. Invalid JSON throws SyntaxError, as `request.json()` does. */
export async function readJsonBody(request: Request, limit = JSON_BODY_LIMIT): Promise<unknown> {
    let text: string;
    try { text = await readBoundedBody(request, limit); }
    catch (error) { if (error instanceof RequestTooLargeError) throw new HttpError(413, "VALIDATION_ERROR", `Request bodies are limited to ${limit} bytes`); throw error; }
    return JSON.parse(text);
}
