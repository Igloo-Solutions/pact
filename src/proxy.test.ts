import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { proxy, config } from "./proxy";
import { requestHost, previewOrigin } from "./modules/pocs/preview-origin";

beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/pact_test");
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-only");
    vi.stubEnv("API_KEY_PEPPER", "synthetic-only");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example");
    vi.stubEnv("POC_PREVIEW_ORIGIN", "https://preview.example");
    vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "false");
});
afterEach(() => vi.unstubAllEnvs());

it("ignores forged forwarding headers unless the operator explicitly trusts ingress", () => {
    const headers = new Headers({ host: "pact.example", "x-forwarded-host": "preview.example" });
    expect(requestHost(headers)).toBe("pact.example");
    const request = new NextRequest("https://pact.example/", { headers });
    expect(proxy(request).status).toBe(200);
    vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "true");
    expect(proxy(request).status).toBe(404);
    headers.set("x-forwarded-host", "preview.example, attacker.example");
    expect(proxy(new NextRequest("https://pact.example/", { headers })).status).toBe(400);
});

it("adds application framing policies without replacing preview isolation", () => {
    const normal = proxy(new NextRequest("https://pact.example/login", { headers: { host: "pact.example" } }));
    expect(normal.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(normal.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(normal.headers.get("permissions-policy")).toContain("camera=()");
    const preview = proxy(new NextRequest("https://preview.example/api/poc-preview/token/index.html", { headers: { host: "PREVIEW.EXAMPLE:443" } }));
    expect(preview.status).toBe(200);
    expect(preview.headers.has("content-security-policy")).toBe(false);
    expect(preview.headers.has("x-frame-options")).toBe(false);
    expect(proxy(new NextRequest("https://preview.example/login", { headers: { host: "preview.example:443" } })).status).toBe(404);
});

it("lets a page run only scripts carrying that request's nonce", () => {
    const policy = (path: string, headers: Record<string, string> = {}) => {
        const response = proxy(new NextRequest("https://pact.example" + path, { headers: { host: "pact.example", ...headers } }));
        return { sent: response.headers.get("content-security-policy") ?? "", rendered: response.headers.get("x-middleware-request-content-security-policy"), nonce: response.headers.get("x-middleware-request-x-nonce") };
    };
    const first = policy("/login"), second = policy("/login");
    expect(first.nonce).toMatch(/^[A-Za-z0-9+/]{24}$/); expect(first.nonce).not.toBe(second.nonce);
    expect(first.sent).toContain(`script-src 'nonce-${first.nonce}' 'strict-dynamic'; form-action 'self'; frame-ancestors 'self'`); expect(first.rendered).toBe(first.sent);
    for (const loose of ["unsafe-inline", "unsafe-eval"]) expect(first.sent).not.toContain(loose);
    // A caller cannot choose the nonce, and a prototype keeps the policy its own route sets.
    const chosen = policy("/login", { "x-nonce": "chosen", "content-security-policy": "script-src 'nonce-chosen'" });
    expect(chosen.nonce).not.toBe("chosen"); expect(chosen.rendered).toBe(chosen.sent); expect(chosen.sent).not.toContain("chosen");
    expect(policy("/api/pocs/p1/versions/1/files/index.html", { "x-nonce": "chosen" })).toEqual({ sent: "", rendered: null, nonce: null });
});

it("rejects unsafe or ambiguous preview origins", () => {
    for (const value of ["http://preview.example", "https://user:pass@preview.example", "https://preview.example/path", "https://preview.example?x=1", "https://pact.example"]) {
        vi.stubEnv("POC_PREVIEW_ORIGIN", value);
        expect(previewOrigin).toThrow();
    }
    vi.stubEnv("POC_PREVIEW_ORIGIN", "http://127.0.0.1:4322");
    expect(previewOrigin()).toBe("http://127.0.0.1:4322");
});

// Every route file under src/app, as a request path with sample parameter values.
const routeFiles = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name === "route.ts" ? [join(dir, entry.name)] : []);
})(join(import.meta.dirname, "app"));
const routePath = (file: string) => "/" + relative(join(import.meta.dirname, "app"), dirname(file)).split(sep)
    .filter(segment => !/^\(.*\)$/.test(segment))
    .map(segment => segment.startsWith("[...") ? "a/b.html" : segment.startsWith("[") ? "x1" : segment).join("/");
const matched = (path: string) => unstable_doesMiddlewareMatch({ config, url: path });
const BODY_METHODS = /export (?:async function|const) (POST|PUT|PATCH|DELETE)\b/;

it("keeps every route with a body-accepting method out of the proxy, wrapped in the same policy", () => {
    const bodyRoutes = routeFiles.filter(file => BODY_METHODS.test(readFileSync(file, "utf8")));
    expect(bodyRoutes.length).toBeGreaterThanOrEqual(20);
    for (const file of bodyRoutes) {
        const source = readFileSync(file, "utf8");
        expect(matched(routePath(file)), routePath(file)).toBe(false);
        // Every handler in the file, including GET, leaves through outsideProxy.
        expect(source, file).not.toMatch(/export (?:async )?function (?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/);
        for (const [, method] of source.matchAll(/export const (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)) expect(source, `${file} ${method}`).toMatch(new RegExp(`export const ${method} = outsideProxy\\(`));
    }
});

it("still runs the proxy on pages and on routes that only read", () => {
    const readOnly = routeFiles.filter(file => !BODY_METHODS.test(readFileSync(file, "utf8")) && !/\/(?:health|ready)\//.test(file.split(sep).join("/") + "/"));
    for (const file of readOnly) {
        if (/export const (?:GET|HEAD) = outsideProxy\(/.test(readFileSync(file, "utf8"))) continue;
        expect(matched(routePath(file)), routePath(file)).toBe(true);
    }
    for (const path of ["/", "/login", "/tasks", "/admin/inbound-email", "/api/users/7/avatar", "/api/pact/events", "/api/pocs/x1/versions/2/archive", "/api/poc-preview/token/index.html", "/mcp/extra", "/api/pact/other", "/api/users/7/avatar/more"]) expect(matched(path), path).toBe(true);
    for (const path of ["/mcp", "/api/pact", "/api/admin", "/api/github", "/api/inbound-email", "/api/users", "/api/users/login", "/api/users/7", "/api/v1/api-keys", "/api/v1/api-keys/k1", "/api/attachments/a1", "/api/pocs/p1/checkin", "/api/pocs/p1/versions/3/preview", "/api/tasks/b1/t1/attachments"]) expect(matched(path), path).toBe(false);
});

it("caps what the proxy can buffer for a stray body below every route limit", async () => {
    const { default: nextConfig } = await import("../next.config.mjs");
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe(64 * 1024);
});
