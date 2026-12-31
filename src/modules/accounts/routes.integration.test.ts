import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { database, id } from "../db";
import { LIMITS } from "./attempts";
import { createUser, updateUser } from "./service";
import { sessionFromHeaders } from "./sessions";

const later: (() => Promise<void>)[] = [], sent: { to: string; text?: string }[] = [];
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<object>(), after: (work: () => Promise<void>) => { later.push(work); } }));
vi.mock("@/lib/email", async importOriginal => ({ ...await importOriginal<object>(), sendEmail: async (message: { to: string; text?: string }) => { sent.push(message); } }));

const ORIGIN = "https://pact.example", password = "Synthetic-account-password-1";
type Handler = (request: Request) => Promise<Response>;
const routes: Record<string, () => Promise<Handler>> = {
    login: async () => (await import("@/app/api/users/login/route")).POST,
    "refresh-token": async () => (await import("@/app/api/users/refresh-token/route")).POST,
    "forgot-password": async () => (await import("@/app/api/users/forgot-password/route")).POST,
    "reset-password": async () => (await import("@/app/api/users/reset-password/route")).POST,
};
async function call(name: keyof typeof routes, body: unknown = {}, headers: Record<string, string> = {}) {
    const response = await (await routes[name]())(new Request(`${ORIGIN}/api/users/${name}`, { method: "POST", body: JSON.stringify(body), headers: { host: "pact.example", origin: ORIGIN, "content-type": "application/json", ...headers } }));
    return { status: response.status, body: await response.json() as Record<string, unknown> & { errors?: { message: string }[] }, cookies: response.headers.getSetCookie() };
}
const pair = (cookies: string[], name: string) => cookies.find(cookie => cookie.startsWith(`${name}=`))?.split(";")[0] ?? "";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("the sign-in and recovery endpoints", () => {
    const suffix = id().slice(0, 8), email = `route-${suffix}@synthetic.invalid`;
    let member: Awaited<ReturnType<typeof createUser>>;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        for (const [name, value] of Object.entries({ DATABASE_URL: uri.toString(), PACT_SESSION_SECRET: id() + id(), WIKI_PUBLIC_ORIGIN: ORIGIN, PACT_TRUST_PROXY_HEADERS: "false", PACT_EMAIL_ENABLED: "true", SMTP_URL: "smtp://127.0.0.1:1", SMTP_FROM_ADDRESS: "pact@synthetic.invalid" })) vi.stubEnv(name, value);
        member = await createUser({ email, password, role: "reader" });
    }, 30000);
    afterAll(async () => { vi.unstubAllEnvs(); await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });
    beforeEach(() => { later.length = 0; sent.length = 0; });

    it("puts the session in its cookie and never in a reply that page scripts can read", async () => {
        const signedIn = await call("login", { email, password });
        const session = pair(signedIn.cookies, "payload-token"), token = session.split("=")[1];
        expect(signedIn.status).toBe(200); expect(signedIn.cookies).toHaveLength(2);
        for (const cookie of signedIn.cookies) { expect(cookie).toContain("HttpOnly"); expect(cookie).toContain("SameSite=Lax"); expect(cookie).toContain("Secure"); }
        expect(pair(signedIn.cookies, "pact-device")).toMatch(/^pact-device=[\w-]+\.[\w-]+$/);
        const renewed = await call("refresh-token", {}, { cookie: session });
        expect(renewed.status).toBe(200);
        // A signed-in browser the account does not know yet is marked now; one that is known keeps its mark.
        expect(pair(renewed.cookies, "pact-device")).toMatch(/^pact-device=[\w-]+\.[\w-]+$/);
        const known = await call("refresh-token", {}, { cookie: `${session}; ${pair(signedIn.cookies, "pact-device")}` });
        expect(known.cookies.map(cookie => cookie.split("=")[0])).toEqual(["payload-token"]);
        for (const reply of [signedIn, renewed]) { expect(JSON.stringify(reply.body)).not.toContain(token.split(".")[2]); expect(reply.body).not.toHaveProperty("token"); expect(reply.body).not.toHaveProperty("refreshedToken"); }
    });

    it("answers a recovery request the same way with or without an account, and mails only an active one", async () => {
        const known = await call("forgot-password", { email }), unknown = await call("forgot-password", { email: `nobody-${suffix}@synthetic.invalid` });
        expect([known.status, known.body]).toEqual([200, { message: "Success" }]); expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
        // Nothing has been looked up or sent when the reply leaves.
        expect(later).toHaveLength(2); expect(sent).toHaveLength(0);
        for (const work of later) await work();
        expect(sent.map(message => message.to)).toEqual([email]);
        const token = /\/admin\/reset\/([0-9a-f]{40})/.exec(sent[0].text ?? "")![1];
        const before = pair((await call("login", { email, password })).cookies, "payload-token");
        const reset = await call("reset-password", { token, password: "Replacement-password-2" });
        expect(reset.status).toBe(200); expect(reset.body).not.toHaveProperty("token");
        expect(await sessionFromHeaders(new Headers({ cookie: before }))).toBeNull();
        expect(await sessionFromHeaders(new Headers({ cookie: pair(reset.cookies, "payload-token") }))).not.toBeNull();
        await updateUser(member.id, { disabled: true }, { ...member, id: 0, role: "admin" });
        later.length = 0; sent.length = 0;
        expect((await call("forgot-password", { email })).status).toBe(200);
        for (const work of later) await work();
        expect(sent).toHaveLength(0);
    });

    it("says where to sign in when the workspace was opened at another address, and lets no administrator skip their own password", async () => {
        const elsewhere = await call("login", { email, password }, { origin: "https://platform.example" });
        expect(elsewhere.status).toBe(403); expect(elsewhere.body.errors?.[0].message).toBe(`Open this workspace at ${ORIGIN} and try again.`);
        const boss = await createUser({ email: `boss-${suffix}@synthetic.invalid`, password, role: "admin" }), other = await createUser({ email: `other-${suffix}@synthetic.invalid`, password, role: "reader" });
        const cookie = pair((await call("login", { email: boss.email, password })).cookies, "payload-token"), admin = (await import("@/app/api/admin/route")).POST;
        const link = async (id: number) => { const response = await admin(new Request(`${ORIGIN}/api/admin`, { method: "POST", body: JSON.stringify({ operation: "members.reset_link", input: { id } }), headers: { host: "pact.example", origin: ORIGIN, "content-type": "application/json", cookie } })); return { status: response.status, text: await response.text() }; };
        expect((await link(other.id)).text).toMatch(/\/admin\/reset\/[0-9a-f]{40}/);
        const own = await link(boss.id); expect(own.status).toBe(400); expect(own.text).toContain("for yourself"); expect(own.text).not.toMatch(/[0-9a-f]{40}/);
    });

    it("refuses more recovery email than a person needs, and says what to do when email is off", async () => {
        const flood = { email: `flood-${suffix}@synthetic.invalid` };
        for (let n = 0; n < LIMITS.resetEmail.count; n++) expect((await call("forgot-password", flood)).status).toBe(200);
        const refused = await call("forgot-password", flood);
        expect(refused.status).toBe(429); expect(refused.body.errors?.[0].message).toMatch(/Use the newest one you received/);
        expect(later).toHaveLength(LIMITS.resetEmail.count);
        vi.stubEnv("PACT_EMAIL_ENABLED", "false"); vi.stubEnv("PACT_EXTERNAL_EFFECTS_ENABLED", "false");
        for (const address of [email, `nobody-${suffix}@synthetic.invalid`]) {
            const off = await call("forgot-password", { email: address });
            expect(off.status).toBe(503); expect(off.body.errors?.[0].message).toMatch(/Ask a workspace administrator/);
        }
    });
});
