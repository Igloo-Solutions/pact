import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { previewToken, PREVIEW_LIFETIME } from "./preview";
import { GET } from "@/app/api/poc-preview/[token]/[...path]/route";

vi.mock("./service", async importOriginal => ({ ...await importOriginal<typeof import("./service")>(), getVersion: vi.fn() }));
vi.mock("./storage", async importOriginal => ({ ...await importOriginal<typeof import("./storage")>(), getFile: vi.fn() }));
vi.mock("../rate-limit", () => ({ rateLimit: vi.fn() }));
import { getVersion } from "./service";
import { getFile } from "./storage";
import { DomainError } from "../db";
const pocId = "d12a6c0f-9c84-4dab-a68d-a5773673d493";
const actor = { userId: "12", keyId: "agent-key", agentId: "e7ca2c0f-9c84-4dab-a68d-a5773673d493", role: "editor" as const, scopes: [], sectionScopes: [] };
const page = "pages/second.html";
const request = (token: string, dest = "document", accept = "text/html") => GET(new Request(`https://preview.example/api/poc-preview/${token}/${page}`, { headers: { host: "preview.example", "sec-fetch-dest": dest, accept } }), { params: Promise.resolve({ token, path: page.split("/") }) });
beforeEach(() => {
    vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "false");
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-preview-signing-test-only");
    vi.stubEnv("API_KEY_PEPPER", "synthetic-test-pepper");
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/pact_test");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example");
    vi.stubEnv("POC_PREVIEW_ORIGIN", "https://preview.example");
    vi.useFakeTimers(); vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it("cannot remove sandbox isolation using a forged forwarded host", async () => {
    const token = previewToken(actor, pocId, 7);
    const response = await GET(new Request(`https://pact.example/api/poc-preview/${token}/${page}`, {
        headers: { host: "pact.example", "x-forwarded-host": "preview.example", accept: "application/json" },
    }), { params: Promise.resolve({ token, path: page.split("/") }) });
    expect(response.status).toBe(404);
    expect(getVersion).not.toHaveBeenCalled();
    expect(getFile).not.toHaveBeenCalled();
});
it("never serves a prototype file as a service worker", async () => {
    const token = previewToken(actor, pocId, 7);
    const response = await GET(new Request(`https://preview.example/api/poc-preview/${token}/sw.js`, { headers: { host: "preview.example", "service-worker": "script", "sec-fetch-dest": "serviceworker" } }), { params: Promise.resolve({ token, path: ["sw.js"] }) });
    expect(response.status).toBe(404); expect(getVersion).not.toHaveBeenCalled(); expect(getFile).not.toHaveBeenCalled();
});
it("serves mobile-friendly expiry recovery without reading private files", async () => {
    const token = previewToken(actor, pocId, 7); vi.advanceTimersByTime(PREVIEW_LIFETIME);
    const response = await request(token), html = await response.text();
    expect(response.status).toBe(401); expect(response.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("This preview link has expired"); expect(html).toContain('name="viewport"');
    expect(html).toContain(`https://pact.example/pocs?poc=${pocId}&amp;version=7&amp;page=pages%2Fsecond.html`);
    expect(html).toContain('rel="noopener noreferrer"'); expect(html).not.toContain(token);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(getVersion).not.toHaveBeenCalled(); expect(getFile).not.toHaveBeenCalled();
});
it("keeps asset and API failures as JSON and gives embedded viewers a usable reload instruction", async () => {
    const token = previewToken(actor, pocId, 7); vi.advanceTimersByTime(PREVIEW_LIFETIME);
    for (const dest of ["script", "empty"]) {
        const response = await request(token, dest, "application/json");
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED", message: "Preview expired. Open it again from PACT." } });
    }
    const embedded = await (await request(token, "iframe")).text();
    expect(embedded).toContain("above this preview"); expect(embedded).not.toContain("<a ");
});
it("does not use a tampered token as a recovery destination", async () => {
    const token = previewToken(actor, pocId, 7), [body, signature] = token.split(".");
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), revision: 99 })).toString("base64url");
    const response = await request(`${tampered}.${signature}`), html = await response.text();
    expect(response.status).toBe(401); expect(html).toContain('href="https://pact.example/pocs"');
    expect(html).not.toContain("version=99"); expect(getVersion).not.toHaveBeenCalled();
});
it("passes the signed agent identity to current authorization and preserves byte-for-byte assets", async () => {
    const bytes = Buffer.from("<!doctype html><h1>Exact prototype</h1>");
    vi.mocked(getVersion).mockResolvedValue({ version: { manifest: [{ path: page, sha256: "hash", size: bytes.length }] } } as Awaited<ReturnType<typeof getVersion>>);
    vi.mocked(getFile).mockResolvedValue(bytes);
    const response = await request(previewToken(actor, pocId, 7));
    expect(response.status).toBe(200); expect(await response.text()).toBe(bytes.toString());
    expect(getVersion).toHaveBeenCalledWith(expect.objectContaining({ agentId: actor.agentId, keyId: actor.keyId }), pocId, 7);
    vi.mocked(getVersion).mockRejectedValue(new DomainError("UNAUTHENTICATED", "Credential unavailable"));
    vi.mocked(getFile).mockClear();
    const denied = await request(previewToken(actor, pocId, 7));
    expect(denied.status).toBe(401); expect(await denied.text()).toContain("This preview is unavailable"); expect(getFile).not.toHaveBeenCalled();
});
