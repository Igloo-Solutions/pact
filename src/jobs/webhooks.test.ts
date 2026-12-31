import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhookSignature } from "./webhooks";

describe("webhook signatures", () => {
    const secret = "synthetic-webhook-secret", body = '{"operation":"tasks.comment"}', now = 1_760_000_000_000;
    it("round-trips a timestamped HMAC header", () => {
        const header = signWebhook(secret, now, body);
        expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
        expect(verifyWebhookSignature(secret, header, body, now + 1000)).toBe(true);
    });
    it("rejects stale, tampered, malformed or wrong-secret headers", () => {
        const header = signWebhook(secret, now, body);
        expect(verifyWebhookSignature(secret, header, body, now + 10 * 60 * 1000)).toBe(false);
        expect(verifyWebhookSignature(secret, header, body + " ", now)).toBe(false);
        expect(verifyWebhookSignature("other-secret", header, body, now)).toBe(false);
        expect(verifyWebhookSignature(secret, "v1=abc", body, now)).toBe(false);
        expect(verifyWebhookSignature(secret, null, body, now)).toBe(false);
    });
});
