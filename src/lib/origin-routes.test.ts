import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

// Every route that changes something refuses a request another site sent through a signed-in browser. A new
// route joins this check by existing, so forgetting the origin check fails here and not in production.
const session = { sid: "s", exp: 1, user: { id: 1, email: "admin@synthetic.invalid", role: "admin", disabled: false, sectionScopes: [] } };
const reached = vi.fn();
vi.mock("@/lib/authenticate", () => ({ authenticateRequest: async () => ({ userId: "1", role: "admin", scopes: ["wiki:read", "wiki:write", "tasks:read", "tasks:write"], sectionScopes: ["documentation"] }) }));
vi.mock("@/modules/accounts/sessions", async importOriginal => ({ ...await importOriginal<object>(), sessionFromHeaders: async () => session }));
vi.mock("@/modules/rate-limit", () => ({ rateLimit: async () => { reached(); } }));
vi.mock("@/modules/db", async importOriginal => ({ ...await importOriginal<object>(),
    database: () => ({ query: async () => { reached(); return { rows: [], rowCount: 0 }; } }), transaction: async () => { reached(); } }));

const app = join(import.meta.dirname, "..", "app");
const routes = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name === "route.ts" ? [join(dir, entry.name)] : []);
})(app).flatMap(file => [...readFileSync(file, "utf8").matchAll(/export const (POST|PUT|PATCH|DELETE)\b/g)]
    .map(([, method]) => ({ file, method, path: "/" + relative(app, dirname(file)).split(sep).join("/") })));
/** Called by other servers and agents with a signature or a key of their own, never on the strength of a cookie. */
const NOT_FOR_BROWSERS = ["/api/github", "/api/inbound-email", "/mcp"];
/** Used before there is a session, so a script may call them without naming an origin. */
const BEFORE_SIGN_IN = ["/api/users/login", "/api/users/first-admin", "/api/users/forgot-password", "/api/users/reset-password"];

beforeEach(() => {
    reached.mockClear();
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/pact_test"); vi.stubEnv("PACT_SESSION_SECRET", "synthetic-only"); vi.stubEnv("API_KEY_PEPPER", "synthetic-only");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example"); vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "false");
});
afterEach(() => vi.unstubAllEnvs());

async function send(route: typeof routes[number], headers: Record<string, string>) {
    const handler = (await import(/* @vite-ignore */ route.file))[route.method] as (request: Request, context: unknown) => Promise<Response>;
    const params = { id: "1", boardId: "b1", taskId: "t1", revision: "1" };
    return handler(new Request("https://pact.example" + route.path.replace(/\[(\w+)\]/g, "1"), { method: route.method, body: "{}", headers: { host: "pact.example", cookie: "payload-token=t", "content-type": "application/json", ...headers } }), { params: Promise.resolve(params) });
}

it("finds the write routes", () => expect(routes.length).toBeGreaterThanOrEqual(22));

for (const route of routes.filter(route => !NOT_FOR_BROWSERS.includes(route.path))) {
    it(`${route.method} ${route.path} refuses another site`, async () => {
        for (const headers of [{ origin: "https://other.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[]) {
            const response = await send(route, headers);
            expect(response.status, JSON.stringify(headers)).toBe(403);
        }
        if (!BEFORE_SIGN_IN.includes(route.path)) expect((await send(route, {})).status, "no origin").toBe(403);
        expect(reached).not.toHaveBeenCalled();
    });
}
