import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { receiveInboundEmail, resetSignatureBudget } from "./http";
import { inboundEmailDefinition } from "./config";
import { screenMessage } from "./intake";
import { parseEmail } from "./parse";
import { message } from "./test-messages";
import { plausibleSignature, REFUSAL_READ_LIMIT, signMessage, transportEnabled, transportStatus, verifySignature } from "./transport";

// Generated for each run: nothing here is, or looks like, a credential.
const secret = `synthetic-${crypto.randomUUID()}`, previous = `synthetic-${crypto.randomUUID()}`;
const now = 1_800_000_000_000, stamp = String(now / 1000);
const body = Buffer.from("From: a@b.example\r\n\r\nhello");

describe("inbound email transport authentication", () => {
    beforeEach(() => { vi.stubEnv("PACT_INBOUND_EMAIL_ENABLED", "true"); vi.stubEnv("PACT_INBOUND_EMAIL_SECRET", secret); vi.stubEnv("PACT_INBOUND_EMAIL_SECRET_PREVIOUS", ""); });
    afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

    it("accepts only a current HMAC over the timestamp and the exact body", () => {
        const signature = signMessage(secret, stamp, body);
        expect(signature).toMatch(/^sha256=[a-f0-9]{64}$/);
        expect(verifySignature(body, stamp, signature, [secret], now)).toBe(true);
        expect(verifySignature(Buffer.concat([body, Buffer.from("!")]), stamp, signature, [secret], now)).toBe(false);
        expect(verifySignature(body, String(Number(stamp) + 1), signature, [secret], now)).toBe(false);
        expect(verifySignature(body, stamp, signMessage("another-secret-another-secret-another", stamp, body), [secret], now)).toBe(false);
        expect(verifySignature(body, stamp, signature, [], now)).toBe(false);
        expect(verifySignature(body, stamp, signature.toUpperCase(), [secret], now)).toBe(false);
        expect(verifySignature(body, stamp, null, [secret], now)).toBe(false);
        expect(verifySignature(body, null, signature, [secret], now)).toBe(false);
        // The secret itself is not a credential on the wire.
        expect(verifySignature(body, stamp, `sha256=${Buffer.from(secret).toString("hex").padEnd(64, "0").slice(0, 64)}`, [secret], now)).toBe(false);
    });

    it("refuses a stale or future timestamp even with a valid signature", () => {
        const old = String(now / 1000 - 301), ahead = String(now / 1000 + 301), edge = String(now / 1000 - 300);
        expect(verifySignature(body, old, signMessage(secret, old, body), [secret], now)).toBe(false);
        expect(verifySignature(body, ahead, signMessage(secret, ahead, body), [secret], now)).toBe(false);
        expect(verifySignature(body, edge, signMessage(secret, edge, body), [secret], now)).toBe(true);
        expect(plausibleSignature("not-a-number", signMessage(secret, stamp, body), now)).toBe(false);
    });

    it("accepts the previous secret during rotation and ignores secrets too short to be one", () => {
        vi.stubEnv("PACT_INBOUND_EMAIL_SECRET_PREVIOUS", previous);
        expect(verifySignature(body, stamp, signMessage(previous, stamp, body), undefined, now)).toBe(true);
        expect(verifySignature(body, stamp, signMessage(secret, stamp, body), undefined, now)).toBe(true);
        expect(transportStatus()).toMatchObject({ switchedOn: true, secretConfigured: true, previousSecretAccepted: true });
        expect(JSON.stringify(transportStatus())).not.toContain(secret);
        vi.stubEnv("PACT_INBOUND_EMAIL_SECRET", "short");
        expect(transportEnabled()).toBe(false);
        expect(verifySignature(body, stamp, signMessage("short", stamp, body), undefined, now)).toBe(false);
    });

    const post = (headers: Record<string, string>, payload: BodyInit | null = body) => receiveInboundEmail(new Request("https://pact.example/api/inbound-email", { method: "POST", headers, body: payload, ...(payload ? { duplex: "half" } : {}) } as RequestInit));

    it("answers 503 while the operator has not switched intake on, before reading anything", async () => {
        vi.stubEnv("PACT_INBOUND_EMAIL_ENABLED", "false");
        expect((await post({})).status).toBe(503);
        vi.stubEnv("PACT_INBOUND_EMAIL_ENABLED", "true"); vi.stubEnv("PACT_INBOUND_EMAIL_SECRET", "");
        expect((await post({})).status).toBe(503);
    });

    it("refuses unsigned, stale and wrongly signed requests without touching the database or logging content", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("DATABASE_URL", "");
        const fresh = String(Math.floor(Date.now() / 1000)), type = { "content-type": "message/rfc822" };
        const refused = [
            await post({ ...type }),
            await post({ ...type, "x-pact-timestamp": fresh }),
            await post({ ...type, "x-pact-timestamp": fresh, "x-pact-signature": "sha256=nothex" }),
            await post({ ...type, "x-pact-timestamp": String(Number(fresh) - 3600), "x-pact-signature": signMessage(secret, String(Number(fresh) - 3600), body) }),
            await post({ ...type, "x-pact-timestamp": fresh, "x-pact-signature": signMessage("wrong-secret-wrong-secret-wrong-secret", fresh, body) }),
            await post({ ...type, "x-pact-timestamp": fresh, "x-pact-signature": signMessage(secret, fresh, Buffer.from("another body")) }),
            await post({ ...type, authorization: `Bearer ${secret}` }),
        ];
        for (const response of refused) {
            expect(response.status).toBe(401);
            expect(await response.json()).toEqual({ error: { code: "UNAUTHENTICATED", message: "A current signature is required" } });
            expect(response.headers.get("cache-control")).toBe("private, no-store");
        }
        const logged = warn.mock.calls.flat().join("\n");
        expect(logged).toContain("inbound_email.rejected");
        expect(logged).not.toMatch(/hello|b\.example|sha256=/);
    });

    it("refuses the wrong content type before reading, and an oversized message without keeping it", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("DATABASE_URL", ""); vi.stubEnv("PACT_INBOUND_EMAIL_MAX_BYTES", "2048");
        const fresh = String(Math.floor(Date.now() / 1000)), big = Buffer.alloc(4096, 97);
        const wrongType = await post({ "content-type": "application/json", "x-pact-timestamp": fresh, "x-pact-signature": signMessage(secret, fresh, body) });
        expect(wrongType.status).toBe(415);
        expect((await wrongType.json()).error).toMatchObject({ code: "VALIDATION_ERROR", permanent: true });
        // Declared larger than PACT reads even to check who sent it: refused at once, never read.
        const unread = new ReadableStream<Uint8Array>({ pull() { throw new Error("The body must not be read"); } });
        expect((await post({ "content-type": "message/rfc822", "content-length": String(REFUSAL_READ_LIMIT + 1), "x-pact-timestamp": fresh, "x-pact-signature": signMessage(secret, fresh, big) }, unread)).status).toBe(413);
        // Over the limit but unsigned: refused as unsigned, and never stored or recorded.
        const stream = () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(big.subarray(0, 1500)); controller.enqueue(big.subarray(1500)); controller.close(); } });
        expect((await post({ "content-type": "message/rfc822", "x-pact-timestamp": fresh, "x-pact-signature": signMessage("wrong-secret-wrong-secret-wrong-secret", fresh, big) }, stream())).status).toBe(401);
        // Over the limit and signed: it is to be recorded for an administrator, so while the database is
        // unavailable the forwarder is told to send it again later rather than to give up on it.
        expect((await post({ "content-type": "message/rfc822", "x-pact-timestamp": fresh, "x-pact-signature": signMessage(secret, fresh, big) }, stream())).status).toBe(503);
    });

    it("refuses requests unread for the rest of the minute once too many signatures were wrong", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("DATABASE_URL", ""); vi.stubEnv("PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE", "2");
        resetSignatureBudget();
        const fresh = String(Math.floor(Date.now() / 1000)), wrong = { "content-type": "message/rfc822", "x-pact-timestamp": fresh, "x-pact-signature": signMessage("wrong-secret-wrong-secret-wrong-secret", fresh, body) };
        const statuses = [(await post(wrong)).status, (await post(wrong)).status];
        const unread = new ReadableStream<Uint8Array>({ pull() { throw new Error("The body must not be read"); } });
        const next = await post({ ...wrong, "x-pact-signature": signMessage(secret, fresh, body) }, unread);
        expect(statuses).toEqual([401, 401]);
        // A minute boundary may fall between the requests and start a fresh budget.
        if (Math.floor(Date.now() / 60000) === Math.floor(Number(fresh) / 60)) { expect(next.status).toBe(429); expect(next.headers.get("retry-after")).toBe("60"); }
        resetSignatureBudget();
    });
});

describe("inbound email screening", () => {
    const definition = inboundEmailDefinition.parse({ routes: [{ address: "support@intake.example", boardId: crypto.randomUUID(), type: "request", statusId: "todo", priorityId: "normal" }] });
    const own = ["notifications@pact.example"];
    const screen = async (parts: Parameters<typeof message>[0], overrides: Partial<typeof definition> = {}) => screenMessage(await parseEmail(message(parts)), { ...definition, ...overrides }, own);

    it("lets ordinary mail through", async () => {
        expect(await screen({})).toBeNull();
        expect(await screen({ headers: { "Auto-Submitted": "no", Precedence: "first-class" } })).toBeNull();
    });
    it("ignores auto-replies, bounces and list mail", async () => {
        expect(await screen({ headers: { "Auto-Submitted": "auto-replied" }, subject: "Out of office" })).toBe("auto_submitted");
        expect(await screen({ headers: { "Auto-Submitted": "auto-generated" } })).toBe("auto_submitted");
        expect(await screen({ headers: { "X-Autoreply": "yes" } })).toBe("auto_submitted");
        expect(await screen({ headers: { Precedence: "auto_reply" } })).toBe("auto_submitted");
        expect(await screen({ from: "Mail Delivery Subsystem <MAILER-DAEMON@mx.example>", subject: "Delivery Status Notification (Failure)" })).toBe("bounce");
        expect(await screen({ headers: { "Return-Path": "<>" } })).toBe("bounce");
        expect(await screen({ headers: { "X-Failed-Recipients": "nobody@gone.example" } })).toBe("bounce");
        expect(await screen({ headers: { "List-Id": "<news.list.example>" } })).toBe("mailing_list");
        expect(await screen({ headers: { "List-Unsubscribe": "<https://list.example/u>" } })).toBe("mailing_list");
        expect(await screen({ headers: { Precedence: "bulk" } })).toBe("mailing_list");
    });
    it("never accepts PACT's own notifications, whatever the rules say, and a routed address only when the instance trusts it", async () => {
        const open = { ignoreAutoSubmitted: false, ignoreBounces: false, ignoreMailingLists: false, trustedSenders: ["@pact.example"] };
        expect(await screen({ from: "PACT <notifications@pact.example>" }, open)).toBe("own_address");
        expect(await screen({ from: "support@intake.example" }, open)).toBe("routed_address");
        // A website form that sends as the mailbox itself and names the visitor in Reply-To.
        const form = { from: "Site form <support@intake.example>", headers: { "Reply-To": "Visitor <visitor@customer.example>", "Auto-Submitted": "auto-generated" } };
        expect(await screen(form)).toBe("routed_address");
        expect(await screen(form, { trustedSenders: ["support@intake.example"] })).toBeNull();
        expect((await parseEmail(message(form))).replyTo).toBe("visitor@customer.example");
        expect((await parseEmail(message({ headers: { "Reply-To": "casey@customer.example" } }))).replyTo).toBeNull();
    });
    it("applies each rule only as the instance configured it", async () => {
        expect(await screen({ headers: { "Auto-Submitted": "auto-generated" } }, { ignoreAutoSubmitted: false })).toBeNull();
        expect(await screen({ headers: { "List-Id": "<news.list.example>" } }, { ignoreMailingLists: false })).toBeNull();
        expect(await screen({ headers: { "Return-Path": "<>" } }, { ignoreBounces: false })).toBeNull();
        // A website form that marks its mail as automated is still wanted; a bounce from the same domain is not.
        expect(await screen({ from: "forms@site.example", headers: { "Auto-Submitted": "auto-generated", Precedence: "bulk" } }, { trustedSenders: ["forms@site.example"] })).toBeNull();
        expect(await screen({ from: "other@site.example", headers: { "Auto-Submitted": "auto-generated" } }, { trustedSenders: ["@site.example"] })).toBeNull();
        expect(await screen({ from: "forms@site.example", headers: { "Return-Path": "<>" } }, { trustedSenders: ["forms@site.example"] })).toBe("bounce");
        expect(await screen({ from: "casey@customer.example" }, { blockedSenders: ["@customer.example"] })).toBe("blocked_sender");
    });
});
