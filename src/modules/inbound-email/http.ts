import { createHash } from "node:crypto";
import { database, DomainError } from "../db";
import { isPreviewHost, requestHost } from "../pocs/preview-origin";
import { receiveMessage, recordRefusal, REFUSED_HEAD_BYTES, SERVICE_ID } from "./intake";
import { badSignaturesPerMinute, concurrentReads, maxMessageBytes, plausibleSignature, ratePerMinute, readSeconds, REFUSAL_READ_LIMIT, signatureVerifier, transportEnabled } from "./transport";

/** The HTTP transport: one signed POST per message, the body being the raw RFC 822 message exactly as
 *  the mailbox holds it. Any mailbox-side forwarder can use it; PACT holds no mailbox credential.
 *
 *  Order matters. The switch and the signature headers are checked before a byte of the body is read,
 *  and `src/proxy.ts` does not run on this route, so nothing reads the body earlier. A request is then
 *  refused unread while the server already reads as many bodies as it allows, or while this minute has
 *  seen too many wrong signatures. The body is read against a limit with its signature computed as it
 *  streams, the signature is compared in constant time, and only then is the rate budget spent and the
 *  message parsed. Responses say nothing about why a signature failed, and logs carry codes and sizes,
 *  never addresses, subjects or bodies. */
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
/** Answers that PACT will give again for the same bytes. They say so in `error.permanent`, which is the
 *  only thing that lets a forwarder stop sending a message: an ingress or proxy page with the same status
 *  carries no such flag, so the forwarder keeps the message and tries it again later. */
export const PERMANENT_STATUSES = [400, 413, 415, 422];
const answer = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
    Response.json({ error: { code, message, ...(PERMANENT_STATUSES.includes(status) ? { permanent: true } : {}) } }, { status, headers: { ...headers, ...extra } });
const log = (level: "log" | "warn", entry: Record<string, unknown>) => console[level](JSON.stringify(entry));
const minute = () => Math.floor(Date.now() / 60000);
/** Per server, in memory: these limits protect this process's memory and time, and a request that is
 *  refused by them never reaches the database. */
let reading = 0, badSignatures = { window: 0, count: 0 };
const badSignaturesNow = () => badSignatures.window === minute() ? badSignatures.count : 0;
const countBadSignature = () => { badSignatures = { window: minute(), count: badSignaturesNow() + 1 }; };
/** Tests only: start a fresh minute's signature budget. */
export const resetSignatureBudget = () => { badSignatures = { window: 0, count: 0 }; };

/** PostgreSQL error classes that say no message can be stored, whatever the message: a lost connection (08),
 *  exhausted resources such as a full disk (53), a shutdown (57P), a system or internal error (58, XX), and a
 *  missing table, column, database or privilege, as after a faulty deployment (42, 3D, 28). */
const PACT_WIDE_DATABASE_ERROR = /^(?:08|53|57P|58|XX|42|3D|28)/;
const PACT_WIDE_NETWORK_ERROR = ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN"];
/** Different messages that failed to store on this server since a message was last stored. One message
 *  failing again and again is that message; several different ones failing in a row is PACT. Kept in memory,
 *  per process: a restart or another server starts again from none, which only costs a few more 500s. */
const DIFFERENT_FAILURES = 3;
let failedMessages = new Set<string>();
/** Tests only: forget the messages that failed to store. */
export const resetStoreFailures = () => { failedMessages = new Set(); };
const errorCode = (error: unknown) => {
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
    return /^[A-Z0-9_]{1,40}$/i.test(code) ? code : "";
};

/** Whether PACT's database answers a trivial query within a few seconds. Asked only after a message failed
 *  to store, to tell a fault in that message from PACT being unavailable. */
async function databaseAnswers(timeoutMs = 3000): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); });
    const probe = Promise.resolve().then(() => database().query("SELECT 1 FROM pact.inbound_emails LIMIT 1")).then(() => true, () => false);
    try { return await Promise.race([probe, late]); }
    finally { clearTimeout(timer); }
}

/** The answer when a verified message could not be stored or recorded. When PACT's database answers and other
 *  messages are being stored, the fault probably concerns this message: 500 with STORE_FAILED, which a forwarder
 *  treats as this message's failure alone, moving it to a later retry and going on with the rest. Otherwise PACT
 *  is unavailable: 503, and a forwarder keeps every message for later. Both are only a guess that paces the
 *  forwarder, and neither is permanent, so neither lets it give up on a message: a fault that affects every
 *  message but is first taken for one message's (a faulty trigger, or a process that has seen no other failure
 *  yet) costs only retries. The log names the scope, never content. */
async function storeFailed(event: string, error: unknown, bytes: number, hash: string, what: string): Promise<Response> {
    const code = errorCode(error);
    let pactWide = PACT_WIDE_DATABASE_ERROR.test(code) || PACT_WIDE_NETWORK_ERROR.includes(code) || !(await databaseAnswers());
    if (!pactWide) {
        if (failedMessages.size < DIFFERENT_FAILURES) failedMessages.add(hash);
        pactWide = failedMessages.size >= DIFFERENT_FAILURES;
    }
    log("warn", { event, scope: pactWide ? "pact" : "message", bytes, ...(code ? { code } : {}) });
    if (pactWide) return answer(503, "DEPENDENCY_UNAVAILABLE", `The message could not be ${what}; send it again`, { "Retry-After": "60" });
    return answer(500, "STORE_FAILED", `This message could not be ${what}; send it again later`);
}

export async function receiveInboundEmail(request: Request): Promise<Response> {
    // The proxy does not run here, so this route refuses the preview hostname itself, as the proxy does for every other route.
    // Next.js always passes a Host header; a request built without one (a test, a direct call) is judged by its URL.
    const host = request.headers.has("host") || request.headers.has("x-forwarded-host") ? requestHost(request.headers) : new URL(request.url).host.toLowerCase();
    if (!host) return new Response("Invalid request host.", { status: 400, headers });
    if (isPreviewHost(host)) return new Response("This address serves POC previews only.", { status: 404, headers });
    if (!transportEnabled()) return answer(503, "DEPENDENCY_UNAVAILABLE", "Email intake is not enabled for this installation");
    const timestamp = request.headers.get("x-pact-timestamp"), signature = request.headers.get("x-pact-signature");
    if (!plausibleSignature(timestamp, signature)) { log("warn", { event: "inbound_email.rejected", reason: "signature_headers" }); return answer(401, "UNAUTHENTICATED", "A current signature is required"); }
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!["message/rfc822", "application/octet-stream"].includes(type)) return answer(415, "VALIDATION_ERROR", "Send the raw message as message/rfc822");
    const limit = maxMessageBytes(), tooLarge = () => answer(413, "VALIDATION_ERROR", `Messages are limited to ${limit} bytes`);
    const declared = request.headers.get("content-length"), declaredBytes = declared && /^\d+$/.test(declared) ? Number(declared) : null;
    // Too large to read even to learn who sent it.
    if (declaredBytes !== null && declaredBytes > REFUSAL_READ_LIMIT) return tooLarge();
    if (reading >= concurrentReads()) { log("warn", { event: "inbound_email.busy" }); return answer(429, "RATE_LIMITED", "Busy; send again shortly", { "Retry-After": "60" }); }
    if (badSignaturesNow() >= badSignaturesPerMinute()) { log("warn", { event: "inbound_email.rejected", reason: "signature_budget" }); return answer(429, "RATE_LIMITED", "Too many unverified requests; send again after one minute", { "Retry-After": "60" }); }
    // Counted before the first await, so concurrent requests cannot all pass the check.
    reading++;
    try {
        const reader = request.body?.getReader();
        if (!reader) return answer(400, "VALIDATION_ERROR", "A message body is required");
        // The signature and the content hash are computed as the body streams. Up to the limit the body is
        // kept; past it only its first bytes are, to read the headers of a message that is then refused.
        const verifier = signatureVerifier(timestamp!), digest = createHash("sha256");
        let chunks: Uint8Array[] = [], size = 0, head: Buffer | null = null, timer: ReturnType<typeof setTimeout> | undefined;
        // One deadline for the whole body. A stalled upload is cut off and counted like a wrong signature.
        const deadline = new Promise<"timeout">(resolve => { timer = setTimeout(() => resolve("timeout"), readSeconds() * 1000); });
        try {
            while (true) {
                const chunk = await Promise.race([reader.read(), deadline]);
                if (chunk === "timeout") {
                    // Cancelled without waiting: a stalled source may never finish cancelling.
                    void reader.cancel().catch(() => undefined); countBadSignature();
                    log("warn", { event: "inbound_email.rejected", reason: "read_timeout", bytes: size });
                    return answer(408, "REQUEST_TIMEOUT", "The message did not arrive in time; send it again");
                }
                if (chunk.done) break;
                size += chunk.value.length;
                if (size > REFUSAL_READ_LIMIT) { void reader.cancel().catch(() => undefined); return tooLarge(); }
                verifier.update(chunk.value); digest.update(chunk.value);
                if (head) continue;
                chunks.push(chunk.value);
                // A copy, so the rest of what was read can be released.
                if (size > limit) { head = Buffer.from(Buffer.concat(chunks).subarray(0, REFUSED_HEAD_BYTES)); chunks = []; }
            }
        } finally { clearTimeout(timer); }
        // A body shorter than it was declared was cut off on the way, by a proxy or ingress limit below this
        // one. The same message will be cut off again, so it is refused as too large rather than as unsigned.
        if (declaredBytes !== null && declaredBytes !== size) { log("warn", { event: "inbound_email.rejected", reason: "incomplete_body", bytes: size, declared: declaredBytes }); return answer(413, "VALIDATION_ERROR", "The message arrived incomplete; it is larger than this installation accepts"); }
        if (!verifier.matches(signature!)) {
            log("warn", { event: "inbound_email.rejected", reason: "signature" });
            countBadSignature();
            return answer(401, "UNAUTHENTICATED", "A current signature is required");
        }
        if (!size) return answer(400, "VALIDATION_ERROR", "A message body is required");
        // One budget for the whole transport, in the shared counter table. A flood from a compromised
        // forwarder is refused here and stays in the mailbox, which sends again later.
        let used: number;
        try { used = (await database().query("INSERT INTO pact.rate_limits(actor,window_id,count) VALUES($1,$2,1) ON CONFLICT(actor,window_id) DO UPDATE SET count=pact.rate_limits.count+1 RETURNING count", [`service:${SERVICE_ID}`, minute()])).rows[0].count; }
        catch (error) { log("warn", { event: "inbound_email.store_failed", scope: "pact", bytes: size, ...(errorCode(error) ? { code: errorCode(error) } : {}) }); return answer(503, "DEPENDENCY_UNAVAILABLE", "The message could not be stored; send it again", { "Retry-After": "60" }); }
        if (used > ratePerMinute()) { log("warn", { event: "inbound_email.rate_limited" }); return answer(429, "RATE_LIMITED", "Message limit reached; send again after one minute", { "Retry-After": "60" }); }
        const label = (request.headers.get("x-pact-transport") ?? "").toLowerCase(), transport = /^[a-z0-9][a-z0-9._-]{0,39}$/.test(label) ? label : "http";
        const hash = digest.digest("hex");
        if (head) {
            // The forwarder sent it and it will never fit: recorded for an administrator, then refused for good.
            try {
                const result = await recordRefusal(head, size, hash, transport, "too_large");
                failedMessages.clear();
                log("warn", { event: "inbound_email.refused", id: result.id, reason: "too_large", duplicate: result.duplicate, bytes: size });
            } catch (error) {
                // Refused for good only once it is on record; otherwise the forwarder is told to send it again.
                if (error instanceof DomainError && error.code === "DEPENDENCY_UNAVAILABLE") return answer(503, error.code, error.message, { "Retry-After": "300" });
                return storeFailed("inbound_email.refusal_not_recorded", error, size, hash, "recorded");
            }
            return tooLarge();
        }
        const body = Buffer.concat(chunks);
        try {
            const result = await receiveMessage(body, transport);
            failedMessages.clear();
            log("log", { event: "inbound_email.received", id: result.id, state: result.state, duplicate: result.duplicate, bytes: body.length });
            // 200 for a message PACT already had, 202 for one it has now stored. Either way the forwarder is done with it.
            return Response.json({ data: { id: result.id, state: result.state, reason: result.reason, duplicate: result.duplicate } }, { status: result.duplicate ? 200 : 202, headers });
        } catch (error) {
            if (error instanceof DomainError && error.code === "DEPENDENCY_UNAVAILABLE") return answer(503, error.code, error.message, { "Retry-After": "300" });
            if (error instanceof DomainError && error.code === "VALIDATION_ERROR") return answer(422, error.code, error.message);
            return storeFailed("inbound_email.store_failed", error, body.length, hash, "stored");
        }
    } finally { reading--; }
}
