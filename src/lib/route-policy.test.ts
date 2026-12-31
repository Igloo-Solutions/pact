import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { outsideProxy } from "./route-policy";
import { declaresMoreThan, readBoundedBytes, readJsonBody, RequestTooLargeError } from "./request-body";
import { HttpError } from "./errors";

beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://unused@localhost/pact_test");
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-only");
    vi.stubEnv("API_KEY_PEPPER", "synthetic-only");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example");
    vi.stubEnv("POC_PREVIEW_ORIGIN", "https://preview.example");
    vi.stubEnv("PACT_TRUST_PROXY_HEADERS", "false");
});
afterEach(() => vi.unstubAllEnvs());

/** A body that counts how often it was read. highWaterMark 0: nothing is pulled until a reader asks. */
function countedBody(bytes: number, chunk = 16 * 1024) {
    const state = { pulls: 0 };
    let remaining = bytes;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { state.pulls++; if (!remaining) { controller.close(); return; } const size = Math.min(remaining, chunk); remaining -= size; controller.enqueue(new Uint8Array(size)); } }, { highWaterMark: 0 });
    return { stream, state };
}
const post = (url: string, body: ReadableStream<Uint8Array> | string | null, headers: Record<string, string> = {}) =>
    new Request(url, { method: "POST", body, headers, duplex: "half" } as RequestInit);

it("refuses the preview hostname and an invalid host before the handler or its body", async () => {
    const handler = vi.fn(async () => new Response("ok"));
    const route = outsideProxy(handler);
    const { stream, state } = countedBody(1024);
    const preview = await route(post("https://preview.example/api/pact", stream, { host: "PREVIEW.example:443" }));
    expect(preview.status).toBe(404); expect(preview.headers.get("cache-control")).toBe("private, no-store");
    expect((await route(post("https://pact.example/api/pact", "{}", { host: "pact.example, evil.example" }))).status).toBe(400);
    // Without a Host header (direct calls and tests) the URL's host is judged.
    expect((await route(post("https://preview.example/api/pact", "{}"))).status).toBe(404);
    expect(handler).not.toHaveBeenCalled(); expect(state.pulls).toBe(0);
});

it("gives a route's response the proxy's headers, over the route's own, and keeps its status, cookies and stream", async () => {
    const route = outsideProxy(async (_request: Request, context: { id: string }) => {
        const headers = new Headers({ "Cache-Control": "private, max-age=300", "Content-Type": "text/plain", "X-Route": context.id });
        headers.append("Set-Cookie", "a=1"); headers.append("Set-Cookie", "b=2");
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("streamed")); controller.close(); } }), { status: 201, statusText: "Created", headers });
    });
    const response = await route(post("https://pact.example/api/pact", "{}", { host: "pact.example" }), { id: "seven" });
    expect(response.status).toBe(201); expect(response.statusText).toBe("Created");
    expect(Object.fromEntries(["cache-control", "x-content-type-options", "referrer-policy", "strict-transport-security", "x-frame-options", "x-route", "content-type"].map(name => [name, response.headers.get(name)]))).toEqual({
        "cache-control": "private, no-store", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
        "strict-transport-security": "max-age=31536000", "x-frame-options": "SAMEORIGIN", "x-route": "seven", "content-type": "text/plain",
    });
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await response.text()).toBe("streamed");
    vi.stubEnv("WIKI_PUBLIC_ORIGIN", "http://127.0.0.1:4322"); vi.stubEnv("POC_PREVIEW_ORIGIN", "");
    expect((await route(post("http://127.0.0.1:4322/api/pact", "{}", { host: "127.0.0.1:4322" }), { id: "x" })).headers.has("strict-transport-security")).toBe(false);
});

it("refuses a declared length over the limit without reading, and cuts a longer stream off at the limit", async () => {
    const declared = countedBody(2048);
    const request = post("https://pact.example/x", declared.stream, { "content-length": "2048" });
    expect(declaresMoreThan(request, 1024)).toBe(true);
    await expect(readBoundedBytes(request, 1024)).rejects.toBeInstanceOf(RequestTooLargeError);
    expect(declared.state.pulls).toBe(0);
    const chunked = countedBody(10 * 1024 * 1024, 1024);
    await expect(readBoundedBytes(post("https://pact.example/x", chunked.stream), 4096)).rejects.toBeInstanceOf(RequestTooLargeError);
    expect(chunked.state.pulls).toBeLessThanOrEqual(6);
    expect((await readBoundedBytes(post("https://pact.example/x", countedBody(4096, 1000).stream), 4096)).length).toBe(4096);
    expect((await readBoundedBytes(new Request("https://pact.example/x"), 10)).length).toBe(0);
    expect(declaresMoreThan(post("https://pact.example/x", "{}", { "content-length": "2" }), 1)).toBe(true);
    expect(declaresMoreThan(post("https://pact.example/x", "{}"), 1)).toBe(false);
});

it("reads JSON within the limit and answers 413 past it", async () => {
    expect(await readJsonBody(post("https://pact.example/x", "{\"a\":1}"), 64)).toEqual({ a: 1 });
    await expect(readJsonBody(post("https://pact.example/x", "{"), 64)).rejects.toBeInstanceOf(SyntaxError);
    const error = await readJsonBody(post("https://pact.example/x", JSON.stringify({ a: "x".repeat(100) })), 64).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpError); expect((error as HttpError).status).toBe(413);
});
