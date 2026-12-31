import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config.mjs";
import { config as proxyConfig } from "../../proxy";
import { DEFAULT_MAX_MESSAGE_BYTES, MAX_MESSAGE_BYTES_CEILING, maxMessageBytes, REFUSAL_READ_LIMIT, signMessage } from "./transport";

// The size path is exercised without a database: the rate counter and the intake are stood in for, so
// what is checked is only what the HTTP transport accepts, refuses and hands on.
const received: number[] = [], refused: { head: number; bytes: number }[] = [], recording = { fails: false }, storing: { error: Error | null } = { error: null }, databaseState = { down: false };
vi.mock("../db", () => ({
    DomainError: class DomainError extends Error { constructor(public code: string, message: string) { super(message); } },
    // The rate counter always answers; the check that the database answers at all fails while it is down.
    database: () => ({ query: async (sql: string) => { if (databaseState.down && sql.startsWith("SELECT 1")) throw new Error("synthetic connection failure"); return { rows: [{ count: 1 }] }; } }),
}));
vi.mock("./intake", () => ({
    SERVICE_ID: "inbound-email", REFUSED_HEAD_BYTES: 512 * 1024,
    recordRefusal: async (head: Buffer, bytes: number) => { if (recording.fails) throw new Error("synthetic database failure"); refused.push({ head: head.length, bytes }); return { id: "00000000-0000-4000-8000-000000000001", state: "refused", reason: "too_large", duplicate: false }; },
    receiveMessage: async (raw: Buffer) => { if (storing.error) throw storing.error; received.push(raw.length); return { id: "00000000-0000-4000-8000-000000000000", state: "processed", reason: null, duplicate: false }; },
}));
const { receiveInboundEmail, resetStoreFailures } = await import("./http");

const MiB = 1024 * 1024;
const secret = `synthetic-${crypto.randomUUID()}`;

describe("inbound email message size", () => {
    beforeEach(() => { received.length = 0; refused.length = 0; storing.error = null; databaseState.down = false; resetStoreFailures(); vi.stubEnv("PACT_INBOUND_EMAIL_ENABLED", "true"); vi.stubEnv("PACT_INBOUND_EMAIL_SECRET", secret); vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "log").mockImplementation(() => {}); });
    afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

    const post = (payload: BodyInit, signed: Buffer, length: number | null, sign = secret, host = "pact.example") => {
        const stamp = String(Math.floor(Date.now() / 1000));
        return receiveInboundEmail(new Request("https://pact.example/api/inbound-email", { method: "POST", body: payload, duplex: "half",
            headers: { host, "content-type": "message/rfc822", ...(length === null ? {} : { "content-length": String(length) }), "x-pact-timestamp": stamp, "x-pact-signature": signMessage(sign, stamp, signed) } } as RequestInit));
    };
    const send = (payload: Buffer, signed: Buffer = payload, length = payload.length) => post(new Uint8Array(payload), signed, length);
    const matches = (path: string) => proxyConfig.matcher.some(pattern => new RegExp(`^${pattern}$`).test(path));

    it("keeps the proxy off the intake route, so no body is buffered before the route checks its signature", () => {
        // Running the proxy makes Next.js read the whole body first, up to its own limit.
        expect(matches("/api/inbound-email")).toBe(false);
        for (const path of ["/api/inbound-email-other", "/api/inbound-email/extra", "/tasks", "/"]) expect(matches(path)).toBe(true);
        const proxyLimit = nextConfig.experimental?.proxyClientMaxBodySize;
        expect(MAX_MESSAGE_BYTES_CEILING).toBeLessThan(REFUSAL_READ_LIMIT);
        expect(typeof proxyLimit).toBe("number");
        vi.stubEnv("PACT_INBOUND_EMAIL_MAX_BYTES", String(200 * MiB));
        expect(maxMessageBytes()).toBe(DEFAULT_MAX_MESSAGE_BYTES);
        vi.stubEnv("PACT_INBOUND_EMAIL_MAX_BYTES", String(MAX_MESSAGE_BYTES_CEILING));
        expect(maxMessageBytes()).toBe(MAX_MESSAGE_BYTES_CEILING);
    });

    it("refuses the preview hostname itself, as the proxy does for every other route", async () => {
        // Synthetic values: publicOrigin reads the whole environment, and the database itself is stood in for.
        vi.stubEnv("DATABASE_URL", "postgresql://synthetic.invalid/none"); vi.stubEnv("API_KEY_PEPPER", `synthetic-${crypto.randomUUID()}`); vi.stubEnv("PACT_SESSION_SECRET", `synthetic-${crypto.randomUUID()}`);
        vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example"); vi.stubEnv("POC_PREVIEW_ORIGIN", "https://preview.example");
        const body = Buffer.from("Subject: x\r\n\r\nhello");
        expect((await post(new Uint8Array(body), body, body.length, secret, "preview.example")).status).toBe(404);
        expect((await post(new Uint8Array(body), body, body.length, secret, "bad host")).status).toBe(400);
        expect((await post(new Uint8Array(body), body, body.length)).status).toBe(202);
    });

    it("accepts a whole 27 to 36 MiB message, the size of a Gmail message near its attachment limit", async () => {
        for (const size of [27 * MiB, DEFAULT_MAX_MESSAGE_BYTES]) {
            const response = await send(Buffer.alloc(size, 97));
            expect(response.status).toBe(202);
        }
        expect(received).toEqual([27 * MiB, DEFAULT_MAX_MESSAGE_BYTES]);
        const tooLarge = await send(Buffer.alloc(DEFAULT_MAX_MESSAGE_BYTES + 1, 97));
        expect(tooLarge.status).toBe(413);
        expect((await tooLarge.json()).error.permanent).toBe(true);
        expect(received).toHaveLength(2);
        // Signed by the forwarder, so it is recorded for an administrator, from its first bytes only.
        expect(refused).toEqual([{ head: 512 * 1024, bytes: DEFAULT_MAX_MESSAGE_BYTES + 1 }]);
        // Not recorded, so not refused for good: the forwarder is told to send it again. While the database
        // answers, the failure is this message's own (500), so the forwarder goes on with other mail; while it
        // does not, PACT is unavailable (503) and the forwarder keeps everything for later.
        recording.fails = true;
        try {
            const unrecorded = await send(Buffer.alloc(DEFAULT_MAX_MESSAGE_BYTES + 1, 97));
            expect(unrecorded.status).toBe(500);
            expect((await unrecorded.json()).error).toEqual({ code: "STORE_FAILED", message: "This message could not be recorded; send it again later" });
            databaseState.down = true;
            const unavailable = await send(Buffer.alloc(DEFAULT_MAX_MESSAGE_BYTES + 1, 97));
            expect(unavailable.status).toBe(503);
            expect((await unavailable.json()).error.permanent).toBeUndefined();
        } finally { recording.fails = false; databaseState.down = false; }
    }, 60000);

    it("answers 500 for a message PACT cannot store while its database answers, and 503 while PACT cannot store any", async () => {
        const logs: string[] = [];
        vi.spyOn(console, "warn").mockImplementation(entry => { logs.push(String(entry)); });
        const failure = (code?: string) => Object.assign(new Error("synthetic store failure"), code ? { code } : {});
        const [one, two, three] = ["one", "two", "three"].map(name => Buffer.from(`Subject: private ${name}\r\n\r\nhello`));
        // A statement timeout on this message's own insert, with the database answering: this message only.
        storing.error = failure("57014");
        const own = await send(one);
        expect(own.status).toBe(500);
        expect(await own.json()).toEqual({ error: { code: "STORE_FAILED", message: "This message could not be stored; send it again later" } });
        expect((await send(one)).status).toBe(500);
        // The database does not answer: PACT is unavailable.
        databaseState.down = true;
        expect((await send(two)).status).toBe(503);
        databaseState.down = false;
        // A lost connection, a full disk, a shutdown or a missing table is PACT's fault whatever the database answers.
        for (const code of ["08006", "53100", "57P01", "42P01", "ECONNREFUSED"]) {
            storing.error = failure(code);
            expect((await send(two)).status).toBe(503);
        }
        // Different messages failing in a row are PACT's fault too: the third is told PACT is unavailable.
        storing.error = failure();
        expect((await send(two)).status).toBe(500);
        expect((await send(three)).status).toBe(503);
        // Once a message is stored, one failing is its own fault again.
        storing.error = null;
        expect((await send(three)).status).toBe(202);
        storing.error = failure();
        expect((await send(two)).status).toBe(500);
        const entries = logs.map(entry => JSON.parse(entry) as { event: string; scope?: string; code?: string });
        expect(entries.filter(entry => entry.event === "inbound_email.store_failed").map(entry => entry.scope)).toEqual(["message", "message", "pact", "pact", "pact", "pact", "pact", "pact", "message", "pact", "message"]);
        expect(entries[0]).toEqual({ event: "inbound_email.store_failed", scope: "message", bytes: one.length, code: "57014" });
        expect(logs.join("\n")).not.toContain("private");
    });

    it("never answers a store failure as permanent, so a fault every message meets cannot make a forwarder give up (Sol review 1)", async () => {
        // A fault in PACT that every insert meets while the database answers, such as a trigger raising P0001: the
        // first two different messages look like their own faults, the third shows it is PACT's. A restart (or another
        // server) starts that count again. Every answer stays one to send again.
        storing.error = Object.assign(new Error("synthetic trigger failure"), { code: "P0001" });
        const messages = ["a", "b", "c", "d"].map(name => Buffer.from(`Subject: shared ${name}\r\n\r\nhello`));
        const answers: [number, { code: string; permanent?: boolean }][] = [];
        for (const restart of [false, true]) {
            if (restart) resetStoreFailures();
            for (const raw of messages) { const response = await send(raw); answers.push([response.status, (await response.json()).error]); }
        }
        expect(answers.map(([status]) => status)).toEqual([500, 500, 503, 503, 500, 500, 503, 503]);
        for (const [, error] of answers) { expect(error.permanent).toBeUndefined(); expect(["STORE_FAILED", "DEPENDENCY_UNAVAILABLE"]).toContain(error.code); }
        expect(received).toEqual([]);
    });

    it("records an oversized message only when its signature proves the forwarder sent it", async () => {
        const big = Buffer.alloc(DEFAULT_MAX_MESSAGE_BYTES + 1024, 97);
        const forged = await post(new Uint8Array(big), big, big.length, "wrong-secret-wrong-secret-wrong-secret");
        expect(forged.status).toBe(401);
        expect(refused).toEqual([]);
        // Declared past what is read even to check the signature: refused at once, unread and unrecorded.
        const huge = await post(new ReadableStream({ pull() { throw new Error("The body must not be read"); } }), Buffer.alloc(0), REFUSAL_READ_LIMIT + 1);
        expect(huge.status).toBe(413);
        expect((await huge.json()).error.permanent).toBe(true);
        // A body that streams past that point without declaring its length is cut off there.
        let sent = 0;
        const endless = new ReadableStream<Uint8Array>({ pull(controller) { sent += MiB; controller.enqueue(new Uint8Array(MiB)); } });
        const cut = await post(endless, Buffer.alloc(0), null);
        expect(cut.status).toBe(413);
        expect(sent / MiB).toBeLessThanOrEqual(REFUSAL_READ_LIMIT / MiB + 2);
        expect(refused).toEqual([]);
    }, 60000);

    it("cuts off a body that stalls, so slow uploads cannot hold the read slots", async () => {
        vi.stubEnv("PACT_INBOUND_EMAIL_CONCURRENCY", "1"); vi.stubEnv("PACT_INBOUND_EMAIL_READ_SECONDS", "1");
        const body = Buffer.from("Subject: stalled\r\n\r\nhello");
        let cancelled = false;
        const stalled = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(body.subarray(0, 5))); }, cancel() { cancelled = true; } });
        const started = Date.now(), response = await post(stalled, body, body.length);
        expect(response.status).toBe(408);
        expect((await response.json()).error.permanent).toBeUndefined();
        expect(cancelled).toBe(true);
        expect(Date.now() - started).toBeLessThan(5000);
        // The slot is free again for the forwarder.
        expect((await send(body)).status).toBe(202);
        // Also when the source never finishes cancelling.
        const stuck = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(body.subarray(0, 5))); }, cancel: () => new Promise<void>(() => {}) });
        expect((await post(stuck, body, body.length)).status).toBe(408);
        expect((await send(body)).status).toBe(202);
    });

    it("reads only as many bodies at once as the server allows and refuses the rest unread", async () => {
        vi.stubEnv("PACT_INBOUND_EMAIL_CONCURRENCY", "1");
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const body = Buffer.from("Subject: slow\r\n\r\nhello");
        const slow = new ReadableStream<Uint8Array>({ async start(controller) { await gate; controller.enqueue(new Uint8Array(body)); controller.close(); } });
        const first = post(slow, body, body.length);
        await new Promise(resolve => setTimeout(resolve, 20));
        const second = await send(body);
        expect(second.status).toBe(429);
        expect(second.headers.get("retry-after")).toBe("60");
        release();
        expect((await first).status).toBe(202);
        expect((await send(body)).status).toBe(202);
    });

    it("refuses a body cut short on the way as too large, a permanent answer, not as an unsigned request", async () => {
        const whole = Buffer.alloc(30 * MiB, 97), cut = whole.subarray(0, 26 * MiB);
        const response = await send(cut, whole, whole.length);
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: { code: "VALIDATION_ERROR", message: "The message arrived incomplete; it is larger than this installation accepts", permanent: true } });
        expect(received).toEqual([]);
    }, 60000);
});
