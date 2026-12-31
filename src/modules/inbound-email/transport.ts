import { createHmac, timingSafeEqual } from "node:crypto";
import { boundedSetting } from "../runtime-config";

/** The HTTP transport's credentials and limits. They are the operator's private environment, like the
 *  SMTP and GitHub webhook secrets, and are never stored in the database or returned by an operation.
 *
 *  A forwarder proves itself by signing each message: `X-PACT-Timestamp` is the Unix time in seconds and
 *  `X-PACT-Signature` is `sha256=` followed by the hex HMAC-SHA256, keyed with the shared secret, of the
 *  timestamp, a full stop and the exact request body. The secret itself never travels. It can only hand
 *  PACT a message; it reads nothing and is not an API key. */
export const MIN_SECRET_LENGTH = 32;
export const SIGNATURE_TOLERANCE_SECONDS = 300;
const usable = (value: string | undefined) => (value && value.length >= MIN_SECRET_LENGTH ? value : undefined);

/** Current secret first. A previous secret stays accepted while a forwarder is being moved to the new one. */
export function transportSecrets(): string[] {
    return [usable(process.env.PACT_INBOUND_EMAIL_SECRET), usable(process.env.PACT_INBOUND_EMAIL_SECRET_PREVIOUS)].filter((value): value is string => !!value);
}
export const transportEnabled = () => process.env.PACT_INBOUND_EMAIL_ENABLED === "true" && !!usable(process.env.PACT_INBOUND_EMAIL_SECRET);
/** Gmail accepts 25 MB of attachments, which is about 35 MB once encoded. `src/proxy.ts` does not run on
 *  this route, so nothing buffers the body before the route has checked the signature headers, and the
 *  proxy's own body limit does not apply here. A test holds that exclusion in place. */
export const DEFAULT_MAX_MESSAGE_BYTES = 36 * 1024 * 1024;
export const MAX_MESSAGE_BYTES_CEILING = 50 * 1024 * 1024;
/** How far past the message limit a body is still read, without being kept, to learn whether a signed
 *  forwarder sent it. A refusal PACT can attribute to the forwarder is recorded for an administrator; one
 *  it cannot (larger than this, or unsigned) is answered and forgotten. */
export const REFUSAL_READ_LIMIT = 64 * 1024 * 1024;
export const maxMessageBytes = () => boundedSetting(process.env.PACT_INBOUND_EMAIL_MAX_BYTES, DEFAULT_MAX_MESSAGE_BYTES, MAX_MESSAGE_BYTES_CEILING, 1024);
export const ratePerMinute = () => boundedSetting(process.env.PACT_INBOUND_EMAIL_RATE_PER_MINUTE, 60, 6000);
/** Bodies read at once by one server. A forwarder sends one message at a time; this bounds the memory
 *  that requests which only look signed can hold while their signature is being checked. */
export const concurrentReads = () => boundedSetting(process.env.PACT_INBOUND_EMAIL_CONCURRENCY, 4, 64);
/** Requests a minute whose signature turned out wrong. Past it, a request is refused before its body is
 *  read until the minute ends; the forwarder keeps its mail and sends it again later. */
/** Seconds a body may take to arrive. A request that stalls is cut off, so slow uploads cannot hold
 *  every read slot; the forwarder's own requests time out well before this. */
export const readSeconds = () => boundedSetting(process.env.PACT_INBOUND_EMAIL_READ_SECONDS, 60, 600);
export const badSignaturesPerMinute = () => boundedSetting(process.env.PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE, 20, 6000);
export function transportStatus() {
    return {
        switchedOn: process.env.PACT_INBOUND_EMAIL_ENABLED === "true",
        secretConfigured: !!usable(process.env.PACT_INBOUND_EMAIL_SECRET),
        previousSecretAccepted: !!usable(process.env.PACT_INBOUND_EMAIL_SECRET_PREVIOUS),
        maxMessageBytes: maxMessageBytes(), ratePerMinute: ratePerMinute(),
        concurrentReads: concurrentReads(), badSignaturesPerMinute: badSignaturesPerMinute(), readSeconds: readSeconds(),
    };
}

export const signMessage = (secret: string, timestamp: string, body: Uint8Array) => `sha256=${createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex")}`;

/** Whether the headers could be a current signature at all. Checked before the body is read, so a
 *  caller with no signature or a stale one never makes the server buffer a message. */
export function plausibleSignature(timestamp: string | null, signature: string | null, now = Date.now()): boolean {
    if (!timestamp || !/^\d{9,11}$/.test(timestamp) || !signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
    return Math.abs(Math.floor(now / 1000) - Number(timestamp)) <= SIGNATURE_TOLERANCE_SECONDS;
}

/** The signature computed while the body streams in, so a body need not be kept to be verified. One
 *  HMAC per accepted secret; `matches` compares in constant time and never stops early on a match. */
export function signatureVerifier(timestamp: string, secrets = transportSecrets()) {
    const macs = secrets.map(secret => createHmac("sha256", secret).update(`${timestamp}.`));
    return {
        update(chunk: Uint8Array) { for (const mac of macs) mac.update(chunk); },
        matches(signature: string): boolean {
            const presented = Buffer.from(signature.slice(7), "hex");
            let valid = false;
            for (const mac of macs) {
                const expected = mac.digest();
                if (expected.length === presented.length && timingSafeEqual(expected, presented)) valid = true;
            }
            return valid;
        },
    };
}

/** Constant-time comparison against every accepted secret; the loop never stops early on a match. */
export function verifySignature(body: Uint8Array, timestamp: string | null, signature: string | null, secrets = transportSecrets(), now = Date.now()): boolean {
    if (!plausibleSignature(timestamp, signature, now) || !secrets.length) return false;
    const verifier = signatureVerifier(timestamp!, secrets);
    verifier.update(body);
    return verifier.matches(signature!);
}
