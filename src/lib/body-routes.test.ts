import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every route class that accepts a body refuses an unauthenticated or oversized request before it reads
// a byte: the routes run outside src/proxy.ts, so nothing has read the body before them either.
const authenticateRequest = vi.fn(async (_request: Request): Promise<unknown> => null);
const sessionFromHeaders = vi.fn(async (_headers: Headers): Promise<unknown> => null);
vi.mock("@/lib/authenticate", () => ({ authenticateRequest: (request: Request) => authenticateRequest(request) }));
vi.mock("@/modules/accounts/sessions", async importOriginal => ({ ...await importOriginal<object>(), sessionFromHeaders: (headers: Headers) => sessionFromHeaders(headers) }));
vi.mock("@/modules/rate-limit", () => ({ rateLimit: vi.fn(async () => undefined) }));
vi.mock("@/mcp/http", () => ({ handleStreamableMcp: vi.fn(async () => new Response("{}")) }));
vi.mock("@/modules/credentials/store", async importOriginal => ({ ...await importOriginal<object>(), recordUsageEvent: vi.fn() }));
// Nothing past the refusal is reached; no database is configured.

const ORIGIN = "https://pact.example";
beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/pact_test");
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-only");
    vi.stubEnv("API_KEY_PEPPER", "synthetic-only");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", ORIGIN);
    vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "false");
    authenticateRequest.mockResolvedValue(null); sessionFromHeaders.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

const member = { userId: "1", role: "editor", scopes: ["wiki:read", "wiki:write"], sectionScopes: ["documentation"] };
const adminSession = { sid: "s", user: { id: 1, role: "admin", disabled: false } };

/** A body that counts reads. highWaterMark 0: nothing is pulled until a reader asks. */
function body(bytes: number) {
    const state = { pulls: 0 }; let remaining = bytes;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { state.pulls++; if (!remaining) { controller.close(); return; } const size = Math.min(remaining, 64 * 1024); remaining -= size; controller.enqueue(new Uint8Array(size).fill(32)); } }, { highWaterMark: 0 });
    return { stream, state };
}
function request(path: string, bytes: number, { declared = true, headers = {} as Record<string, string> } = {}) {
    const counted = body(bytes);
    const sent = new Request(ORIGIN + path, { method: "POST", body: counted.stream, duplex: "half", headers: { host: "pact.example", origin: ORIGIN, "content-type": "application/json", ...(declared ? { "content-length": String(bytes) } : {}), ...headers } } as RequestInit);
    return { sent, state: counted.state };
}

type Handler = (request: Request, context: never) => Promise<Response>;
const routes: Record<string, () => Promise<Handler>> = {
    pact: async () => (await import("@/app/api/pact/route")).POST,
    mcp: async () => (await import("@/app/mcp/route")).POST,
    admin: async () => (await import("@/app/api/admin/route")).POST,
    apiKeys: async () => (await import("@/app/api/v1/api-keys/route")).POST,
    users: async () => (await import("@/app/api/users/route")).POST,
    login: async () => (await import("@/app/api/users/login/route")).POST,
    forgot: async () => (await import("@/app/api/users/forgot-password/route")).POST,
    github: async () => (await import("@/app/api/github/route")).POST,
    checkin: async () => (await import("@/app/api/pocs/[id]/checkin/route")).POST,
    attachments: async () => (await import("@/app/api/tasks/[boardId]/[taskId]/attachments/route")).POST,
};
const noParams = undefined as never;

describe("authenticated routes refuse an unauthenticated caller unread", () => {
    it.each([
        ["/api/pact", routes.pact, 401], ["/mcp", routes.mcp, 401], ["/api/admin", routes.admin, 401],
        ["/api/v1/api-keys", routes.apiKeys, 401], ["/api/users", routes.users, 401],
    ] as const)("%s", async (path, load, status) => {
        const { sent, state } = request(path, 30 * 1024 * 1024);
        const response = await (await load())(sent, noParams);
        expect(response.status).toBe(status); expect(state.pulls).toBe(0);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
    });
    it.each([
        ["/api/pocs/p1/checkin", routes.checkin, { params: Promise.resolve({ id: "p1" }) }, "application/zip"],
        ["/api/tasks/b1/t1/attachments", routes.attachments, { params: Promise.resolve({ boardId: "b1", taskId: "t1" }) }, "application/zip"],
    ] as const)("%s", async (path, load, params, type) => {
        const { sent, state } = request(path, 30 * 1024 * 1024, { headers: { "content-type": type, "x-file-name": "a.zip" } });
        const response = await (await load())(sent, params as never);
        expect(response.status).toBe(401); expect(state.pulls).toBe(0);
    });
});

describe("routes refuse an oversized body after credentials, before or while reading it", () => {
    it.each([
        ["/api/pact", routes.pact, (): void => { authenticateRequest.mockResolvedValue(member); }, 1100000],
        ["/mcp", routes.mcp, (): void => { authenticateRequest.mockResolvedValue({ ...member, keyId: "k" }); }, 1100000],
        ["/api/admin", routes.admin, (): void => { sessionFromHeaders.mockResolvedValue(adminSession); }, 1100000],
        ["/api/v1/api-keys", routes.apiKeys, (): void => { authenticateRequest.mockResolvedValue(member); }, 64 * 1024],
        ["/api/users", routes.users, (): void => { sessionFromHeaders.mockResolvedValue(adminSession); }, 64 * 1024],
        ["/api/users/login", routes.login, (): void => undefined, 64 * 1024],
        ["/api/users/forgot-password", routes.forgot, (): void => undefined, 64 * 1024],
    ] as const)("%s", async (path, load, signIn, limit) => {
        signIn();
        const handler = await load();
        const headers: Record<string, string> = path === "/mcp" ? { authorization: "Bearer k" } : {};
        const declared = request(path, limit + 1, { headers });
        expect((await handler(declared.sent, noParams)).status).toBe(413);
        expect(declared.state.pulls).toBe(0);
        const streamed = request(path, 8 * limit, { declared: false, headers });
        expect((await handler(streamed.sent, noParams)).status).toBe(413);
        expect(streamed.state.pulls).toBeLessThanOrEqual(Math.ceil(limit / (64 * 1024)) + 2);
    });

    it("/api/github refuses unread while disabled, and refuses an oversized delivery before its signature", async () => {
        const handler = await routes.github();
        const disabled = request("/api/github", 2000000);
        expect((await handler(disabled.sent, noParams)).status).toBe(503); expect(disabled.state.pulls).toBe(0);
        vi.stubEnv("PACT_GITHUB_SYNC_ENABLED", "true"); vi.stubEnv("GITHUB_WEBHOOK_SECRET", "synthetic-webhook-secret");
        const declared = request("/api/github", 1000001);
        expect((await handler(declared.sent, noParams)).status).toBe(413); expect(declared.state.pulls).toBe(0);
        const streamed = request("/api/github", 3000000, { declared: false });
        expect((await handler(streamed.sent, noParams)).status).toBe(413); expect(streamed.state.pulls).toBeLessThanOrEqual(18);
    });
});
