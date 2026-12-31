import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pbkdf2Sync } from "node:crypto";
import { callerAddress, deviceKnows, deviceToken, signInAttempts } from "./attempts";
import { assertRoom, verifyNobody, verifyPassword } from "./passwords";

beforeEach(() => vi.stubEnv("PACT_SESSION_SECRET", "synthetic-attempts-secret"));
afterEach(() => vi.unstubAllEnvs());

describe("where a sign-in comes from", () => {
    const from = (value?: string) => callerAddress(new Headers(value === undefined ? {} : { "x-real-ip": value }));
    it("trusts no header until the operator names one", () => {
        expect(from("203.0.113.7")).toBeNull();
        vi.stubEnv("PACT_CLIENT_ADDRESS_HEADER", "X-Real-IP");
        expect(from("203.0.113.7")).toBe("203.0.113.7"); expect(from()).toBeNull();
        for (const value of ["203.0.113.7, 198.51.100.2", "not-an-address", ""]) expect(from(value)).toBeNull();
    });
    it("ignores a header name that no request can carry, and says so once", () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            for (const name of ["X-Real-IP:", "x real ip"]) {
                vi.stubEnv("PACT_CLIENT_ADDRESS_HEADER", name); log.mockClear();
                expect(from("203.0.113.7")).toBeNull(); expect(from("203.0.113.7")).toBeNull(); expect(log).toHaveBeenCalledOnce();
            }
        } finally { log.mockRestore(); }
    });
    it("treats one IPv6 network as one caller", () => {
        vi.stubEnv("PACT_CLIENT_ADDRESS_HEADER", "x-real-ip");
        expect(from("2001:db8:1:2:aaaa::1")).toBe(from("2001:0DB8:0001:0002:ffff:1:2:3"));
        expect(from("2001:db8::1")).toBe("2001:db8:0:0"); expect(from("2001:db8:1:3::1")).not.toBe(from("2001:db8:1:2::1"));
        expect(from("::1")).toBe("0:0:0:0"); expect(from("::ffff:203.0.113.7")).toBe("203.0.113.7");
    });
});

describe("a browser that has signed in before", () => {
    const email = "person@synthetic.invalid", salt = "a".repeat(64), address = "203.0.113.7";
    const kinds = (caller: Parameters<typeof signInAttempts>[2], as: string | null = salt) => signInAttempts(email, as, caller).map(({ kind }) => kind);
    it("is recognized for that account and password only", () => {
        const token = deviceToken(email, salt);
        expect(deviceKnows(token, email, salt)).toBe(true);
        expect(deviceKnows(token, "other@synthetic.invalid", salt)).toBe(false);
        expect(deviceKnows(token, email, "b".repeat(64))).toBe(false);
        for (const forged of ["", ".", "nonce.", token + "x", `other.${token.split(".")[1]}`, `${token}.extra`]) expect(deviceKnows(forged, email, salt)).toBe(false);
        vi.stubEnv("PACT_SESSION_SECRET", "another-secret");
        expect(deviceKnows(token, email, salt)).toBe(false);
    });
    it("is counted apart from strangers, and an address without an account is counted like any stranger", () => {
        const device = deviceToken(email, salt);
        // The address is left out: others there may have used up its tries.
        expect(kinds({ address, device })).toEqual(["device"]);
        expect(kinds({ address: null, device })).toEqual(["device"]);
        expect(kinds({ address, device: null })).toEqual(["address", "pair", "account"]);
        expect(kinds({ address, device }, null)).toEqual(["address", "pair", "account"]);
    });
    it("keeps no email or address in the names it counts under", () => {
        const stored = JSON.stringify(signInAttempts(email, salt, { address, device: null }));
        expect(stored).not.toContain("person"); expect(stored).not.toContain(address);
    });
});

describe("password hashes that name their cost", () => {
    const password = "Synthetic-account-password-1", salt = "0123456789abcdef".repeat(4);
    const named = (rounds: number, key = password) => `pbkdf2-sha256$${rounds}$${pbkdf2Sync(key, salt, rounds, 32, "sha256").toString("hex")}`;
    it("reads them beside the older format, and refuses an absurd cost without doing the work", async () => {
        expect(await verifyPassword(password, salt, named(60_000))).toBe(true);
        expect(await verifyPassword(password, salt, named(60_000, "Another-password-2"))).toBe(false);
        expect(await verifyPassword(password, salt, `pbkdf2-sha256$9000000$${"0".repeat(64)}`)).toBe(false);
        expect(await verifyPassword(password, salt, `pbkdf2-sha256$60000$${"0".repeat(10)}`)).toBe(false);
    });
    it("checks two at a time, lets a known browser go first and turns strangers away when the line is full", async () => {
        const order: string[] = [], quick = named(10_000);
        const check = (name: string, known = false) => verifyPassword(password, salt, quick, known).then(valid => { order.push(name); return valid; });
        const strangers = Array.from({ length: 42 }, (_, n) => check(`stranger-${n}`));
        expect(() => assertRoom(false)).toThrow(/busy/); expect(() => assertRoom(true)).not.toThrow();
        await expect(check("one too many")).rejects.toMatchObject({ status: 503 });
        const owner = check("owner", true);
        expect((await Promise.all([...strangers, owner])).every(Boolean)).toBe(true);
        expect(order.indexOf("owner")).toBeLessThan(5); expect(order).toHaveLength(43);
        expect(() => assertRoom(false)).not.toThrow(); expect(await check("later")).toBe(true);
    });
    it("never accepts a password for an address without an account", async () => {
        for (const attempt of [password, "", "0"]) expect(await verifyNobody(attempt)).toBe(false);
    });
});
