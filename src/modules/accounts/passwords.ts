import { pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError } from "@/lib/errors";
export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validatePassword } from "@/lib/password-rules";

/** Stored password format inherited from the previous authentication layer: PBKDF2-SHA256,
 *  25,000 rounds, a 512-byte key, hex-encoded, with a 32-byte hex salt. Every existing
 *  `users.salt`/`users.hash` pair verifies unchanged, so nobody has to reset a password
 *  because the login implementation moved into PACT. */
const LEGACY_ITERATIONS = 25_000;
const LEGACY_KEY_LENGTH = 512;
const DIGEST = "sha256";
/** A hash that names its own cost: `pbkdf2-sha256$<rounds>$<hex>`. This release only reads it. The next one
 *  writes it, so going back one release never leaves someone with a password that release cannot check. */
const NAMED = /^pbkdf2-sha256\$(\d{5,7})\$([0-9a-f]{64})$/;
const MAX_ITERATIONS = 2_000_000;

function derive(password: string, salt: string, iterations = LEGACY_ITERATIONS, length = LEGACY_KEY_LENGTH): Promise<Buffer> {
    return new Promise((resolve, reject) => pbkdf2(password, salt, iterations, length, DIGEST, (error, key) => error ? reject(error) : resolve(key)));
}

export async function hashPassword(password: string): Promise<{ salt: string; hash: string }> {
    const salt = randomBytes(32).toString("hex");
    const hash = (await derive(password, salt)).toString("hex");
    return { salt, hash };
}

/** Checking a password is slow on purpose, and it runs on a few threads the whole server shares. So two run at a
 *  time and the rest wait in line: a flood of sign-ins cannot stall everyone's work. A known browser goes first
 *  and is never turned away. */
const AT_ONCE = 2, LINE = 40;
const line: (() => void)[] = [];
let running = 0;
/** Refuse a stranger when the line is full. Call it before counting a try, so being turned away costs none. */
export function assertRoom(known: boolean): void {
    if (!known && line.length >= LINE) throw new HttpError(503, "DEPENDENCY_UNAVAILABLE", "Sign-in is busy. Try again in a moment.");
}
async function inTurn<T>(known: boolean, work: () => Promise<T>): Promise<T> {
    if (running < AT_ONCE) running++;
    else {
        assertRoom(known);
        await new Promise<void>(resolve => { if (known) line.unshift(resolve); else line.push(resolve); });
    }
    // The next in line takes this place over, so `running` drops only when nobody waits.
    try { return await work(); } finally { const next = line.shift(); if (next) next(); else running--; }
}

export async function verifyPassword(password: string, salt: string | null, hash: string | null, known = false): Promise<boolean> {
    if (typeof salt !== "string" || typeof hash !== "string" || !salt || !hash) return false;
    const named = NAMED.exec(hash);
    if (named && Number(named[1]) > MAX_ITERATIONS) return false;
    const expected = Buffer.from(named ? named[2] : hash, "hex");
    const actual = await inTurn(known, () => named ? derive(password, salt, Number(named[1]), expected.length) : derive(password, salt));
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const NOBODY = { salt: "0".repeat(64), hash: "0".repeat(LEGACY_KEY_LENGTH * 2) };
/** The same work as checking a real password, for an address without an account, so the time a refusal takes
 *  does not tell which addresses have one. */
export async function verifyNobody(password: string): Promise<false> {
    await verifyPassword(password, NOBODY.salt, NOBODY.hash);
    return false;
}
