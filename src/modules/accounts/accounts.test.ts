import { describe, expect, it, vi } from "vitest";
import { pbkdf2Sync } from "node:crypto";
import { hashPassword, validatePassword, verifyPassword } from "./passwords";
import { userWriteSchema } from "./service";
import { SESSION_COOKIE, SESSION_LIFETIME_SECONDS, expiredSessionCookie, sessionCookie, signSessionToken, tokenFromHeaders, verifySessionToken } from "./tokens";

/** Fixtures produced with the previous authentication layer's own routines (PBKDF2 via its hashing function,
 *  HS256 via jose with its key derivation) so this module is proven against stored data, not against itself. */
const PASSWORD_VECTOR = { password: "Synthetic-fixture-password-1", salt: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", hashPrefix: "bf441a20ff461234852da19b78da253d", hashLength: 1024 };
const TOKEN_VECTOR = {
    secret: "synthetic-session-secret-for-token-vector",
    // Assembled from its three segments so the synthetic vector is not mistaken for a leaked credential.
    token: ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJpZCI6NywiY29sbGVjdGlvbiI6InVzZXJzIiwiZW1haWwiOiJ2ZWN0b3JAc3ludGhldGljLmludmFsaWQiLCJzaWQiOiIxMTExMTExMS0yMjIyLTQzMzMtODQ0NC01NTU1NTU1NTU1NTUiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6NDEwMjQ0NDgwMH0", "pQq3mznO--mr3e75eTv9f7ZJYY8hXltLA0GKKU3dycE"].join("."),
    claims: { id: 7, collection: "users", email: "vector@synthetic.invalid", sid: "11111111-2222-4333-8444-555555555555", iat: 1800000000, exp: 4102444800 },
};

describe("stored password compatibility", () => {
    it("verifies a hash produced by the previous PBKDF2 routine", async () => {
        const stored = pbkdf2Sync(PASSWORD_VECTOR.password, PASSWORD_VECTOR.salt, 25000, 512, "sha256").toString("hex");
        expect(stored.startsWith(PASSWORD_VECTOR.hashPrefix)).toBe(true);
        expect(stored).toHaveLength(PASSWORD_VECTOR.hashLength);
        expect(await verifyPassword(PASSWORD_VECTOR.password, PASSWORD_VECTOR.salt, stored)).toBe(true);
        expect(await verifyPassword("Synthetic-fixture-password-2", PASSWORD_VECTOR.salt, stored)).toBe(false);
        expect(await verifyPassword(PASSWORD_VECTOR.password, null, stored)).toBe(false);
        expect(await verifyPassword(PASSWORD_VECTOR.password, PASSWORD_VECTOR.salt, "00ff")).toBe(false);
    });
    it("produces hashes in the same format", async () => {
        const { salt, hash } = await hashPassword("Another-synthetic-password-9");
        expect(salt).toMatch(/^[0-9a-f]{64}$/); expect(hash).toMatch(/^[0-9a-f]{1024}$/);
        expect(await verifyPassword("Another-synthetic-password-9", salt, hash)).toBe(true);
        expect(validatePassword("short")).toMatch(/at least/); expect(validatePassword("x".repeat(129))).toMatch(/at most/); expect(validatePassword("eleven-char")).toMatch(/at least 12/); expect(validatePassword("long-enough-1")).toBeNull();
    });
});

describe("session token compatibility", () => {
    it("verifies a token issued with the previous key derivation and claim set", () => {
        vi.stubEnv("PACT_SESSION_SECRET", TOKEN_VECTOR.secret);
        try {
            expect(verifySessionToken(TOKEN_VECTOR.token, 1800000001000)).toEqual(TOKEN_VECTOR.claims);
            expect(verifySessionToken(TOKEN_VECTOR.token, 4102444800000)).toBeNull();
            expect(verifySessionToken(TOKEN_VECTOR.token.slice(0, -2) + "AA", 1800000001000)).toBeNull();
            vi.stubEnv("PACT_SESSION_SECRET", "a-different-secret");
            expect(verifySessionToken(TOKEN_VECTOR.token, 1800000001000)).toBeNull();
        } finally { vi.unstubAllEnvs(); }
    });
    it("accepts the earlier PAYLOAD_SECRET variable name and signs verifiable month-long tokens", () => {
        vi.stubEnv("PACT_SESSION_SECRET", ""); vi.stubEnv("PAYLOAD_SECRET", TOKEN_VECTOR.secret);
        try {
            expect(verifySessionToken(TOKEN_VECTOR.token, 1800000001000)?.sid).toBe(TOKEN_VECTOR.claims.sid);
            const now = 1800000000000;
            const { token, exp } = signSessionToken({ id: 9, email: "m@synthetic.invalid", sid: "abc" }, now);
            expect(exp).toBe(1800000000 + SESSION_LIFETIME_SECONDS);
            expect(verifySessionToken(token, now)).toMatchObject({ id: 9, sid: "abc", collection: "users" });
            const cookie = sessionCookie(token, exp);
            expect(cookie.startsWith(`${SESSION_COOKIE}=${token}; Expires=`)).toBe(true);
            expect(cookie).toContain("HttpOnly"); expect(cookie).toContain("SameSite=Lax"); expect(cookie).not.toContain("Secure");
            expect(expiredSessionCookie()).toMatch(/^payload-token=; Expires=/);
            expect(tokenFromHeaders(new Headers({ cookie: `other=1; ${SESSION_COOKIE}=${token}; x=2` }))).toBe(token);
            expect(tokenFromHeaders(new Headers({ authorization: `JWT ${token}` }))).toBe(token);
            expect(tokenFromHeaders(new Headers({ authorization: "Bearer wiki_abc" }))).toBeNull();
        } finally { vi.unstubAllEnvs(); }
    });
    it("marks cookies Secure on an https origin", () => {
        vi.stubEnv("PACT_SESSION_SECRET", TOKEN_VECTOR.secret); vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.example");
        try { expect(sessionCookie("t", 4102444800)).toContain("; Secure"); } finally { vi.unstubAllEnvs(); }
    });
});

describe("member form fields", () => {
    it("accepts generated passwords with any characters", () => {
        for (const password of ["v_sTQVrCtt8EFPCQAmL9", "Ab1!@#$%^&*()_+{}|:\"<>?~`", "correct horse battery staple", "pässwörd-ünïcödé"]) {
            expect(validatePassword(password)).toBeNull();
            expect(userWriteSchema.safeParse({ password }).success).toBe(true);
        }
    });
    it("normalizes handles and names the handle field when one is invalid", () => {
        expect(userWriteSchema.parse({ handle: " @Alex-L " }).handle).toBe("alex-l");
        expect(userWriteSchema.parse({ handle: "" }).handle).toBe("");
        const invalid = userWriteSchema.safeParse({ handle: "v_sTQVrCtt8EFPCQAmL9" });
        expect(invalid.success).toBe(false);
        expect(invalid.error?.issues[0]?.message).toMatch(/^Handle:/);
    });
});
