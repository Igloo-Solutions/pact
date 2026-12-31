import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { postWebhook, webhookAddressAllowed, webhookDestination, webhookLookup } from "./webhook-transport";

afterEach(() => vi.unstubAllEnvs());

it("blocks metadata, special-use and unapproved private addresses including mapped IPv6", () => {
    for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "100.64.1.1", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
        expect(webhookAddressAllowed(address, false), address).toBe(false);
        expect(webhookAddressAllowed(address, true), address).toBe(true);
    }
    for (const address of ["169.254.169.254", "::ffff:169.254.169.254", "fd00:ec2::254", "fd20:ce::254", "100.100.100.200", "::ffff:100.100.100.200", "0.0.0.0", "224.0.0.1", "fe80::1", "2001:db8::1", "2002::1", "3fff::1", "not-an-address"]) expect(webhookAddressAllowed(address, true), address).toBe(false);
    for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(webhookAddressAllowed(address, false), address).toBe(true);
});

it("requires explicit private origins and honors an optional exact-origin allowlist", () => {
    vi.stubEnv("PACT_WEBHOOK_PRIVATE_ORIGINS", "");
    vi.stubEnv("PACT_WEBHOOK_ALLOWED_ORIGINS", "https://receiver.example");
    for (const url of ["https://other.example", "https://receiver.example.evil.invalid", "https://user:pass@receiver.example", "https://receiver.example/#secret", "http://127.0.0.1:9000"]) expect(() => webhookDestination(url)).toThrow();
    expect(webhookDestination("https://receiver.example/hook").privateAllowed).toBe(false);
    vi.stubEnv("PACT_WEBHOOK_ALLOWED_ORIGINS", "http://127.0.0.1:9000");
    vi.stubEnv("PACT_WEBHOOK_PRIVATE_ORIGINS", "http://127.0.0.1:9000");
    expect(webhookDestination("http://127.0.0.1:9000/hook").privateAllowed).toBe(true);
});

it("pins one validated DNS result and rejects mixed public/private answers", async () => {
    const resolve = vi.fn().mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "1.1.1.1", family: 4 }]);
    const callback = vi.fn();
    webhookLookup(false, resolve)("receiver.example", { all: true }, callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(null, [{ address: "8.8.8.8", family: 4 }], 4));
    expect(resolve).toHaveBeenCalledTimes(1);
    resolve.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }]);
    callback.mockClear();
    webhookLookup(false, resolve)("receiver.example", {}, callback);
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(expect.any(Error), ""));
});

it("delivers only to an explicitly approved local origin and never follows redirects", async () => {
    let calls = 0;
    const server = createServer((request, response) => { calls++; request.resume(); response.writeHead(302, { Location: "/must-not-follow" }).end("ignored"); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        vi.stubEnv("PACT_WEBHOOK_ALLOWED_ORIGINS", ""); vi.stubEnv("PACT_WEBHOOK_PRIVATE_ORIGINS", "");
        await expect(postWebhook(`${origin}/hook`, { method: "POST", body: "{}" })).rejects.toThrow();
        expect(calls).toBe(0);
        vi.stubEnv("PACT_WEBHOOK_PRIVATE_ORIGINS", origin);
        await expect(postWebhook(`${origin}/hook`, { method: "POST", body: "{}" })).resolves.toEqual({ ok: false, status: 302 });
        expect(calls).toBe(1);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it("aborts a receiver that never returns headers", async () => {
    const server = createServer(request => request.resume());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv("PACT_WEBHOOK_ALLOWED_ORIGINS", ""); vi.stubEnv("PACT_WEBHOOK_PRIVATE_ORIGINS", origin);
    try {
        await expect(postWebhook(origin, { method: "POST", body: "{}", signal: AbortSignal.timeout(50) })).rejects.toThrow("unavailable or blocked");
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
