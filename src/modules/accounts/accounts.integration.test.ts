import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { database, id } from "../db";
import { LIMITS, resetAttempts, signInAttempts, take, type Caller } from "./attempts";
import { housekeeping } from "../../jobs/housekeeping";
import { createFirstAdmin, createUser, deleteUser, getUser, lockStates, updateUser } from "./service";
import { beginPasswordReset, completePasswordReset, login, renewSession, revokeSessions, sessionFromHeaders, unlockAccount } from "./sessions";
import { SESSION_COOKIE, SESSION_MAX_DAYS, signSessionToken } from "./tokens";

// Every password check goes through here, so a test can count the work and change the account while it runs.
const checks = vi.hoisted(() => ({ costs: [] as string[], during: null as null | (() => Promise<unknown>) }));
vi.mock("node:crypto", async importOriginal => {
    const original = await importOriginal<typeof import("node:crypto")>();
    const pbkdf2 = (password: string, salt: string, rounds: number, length: number, digest: string, done: (error: Error | null, key: Buffer) => void) => {
        checks.costs.push(`${rounds}/${length}/${digest}`);
        const during = checks.during; checks.during = null;
        void Promise.resolve(during?.()).then(() => original.pbkdf2(password, salt, rounds, length, digest, done));
    };
    return { ...original, default: original, pbkdf2 };
});

const enabled = !!process.env.PACT_TEST_DATABASE_URL;
const password = "Synthetic-account-password-1";
const cookie = (token: string) => new Headers({ cookie: `${SESSION_COOKIE}=${token}` });

describe.skipIf(!enabled)("accounts and sessions on the existing users tables", () => {
    const suffix = id().slice(0, 8);
    let admin: Awaited<ReturnType<typeof createUser>>, member: Awaited<ReturnType<typeof createUser>>;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id(); process.env.WIKI_PUBLIC_ORIGIN = "http://localhost:4322";
        admin = await createUser({ email: `admin-${suffix}@synthetic.invalid`, password, role: "admin" });
        member = await createUser({ email: `member-${suffix}@synthetic.invalid`, password, role: "reader", sectionScopes: ["documentation"], displayName: "Member Fixture", handle: `member-${suffix}` });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("signs in, resolves the session from the cookie, renews only the live row and signs out one or all sessions", async () => {
        const first = await login(member.email, password);
        const second = await login(member.email.toUpperCase(), password);
        expect(first.user.id).toBe(member.id); expect(first.sid).not.toBe(second.sid);
        expect(first.user).not.toHaveProperty("hash"); expect(first.user).not.toHaveProperty("salt");
        const session = await sessionFromHeaders(cookie(first.token));
        expect(session?.sid).toBe(first.sid); expect(session?.user.sectionScopes).toEqual(["documentation"]); expect(session?.user.displayName).toBe("Member Fixture");
        expect(await sessionFromHeaders(new Headers({ authorization: `JWT ${first.token}` }))).toMatchObject({ sid: first.sid });
        const renewed = await renewSession(session!);
        expect(renewed).not.toBeNull();
        expect((await database().query("SELECT expires_at FROM users_sessions WHERE id=$1", [first.sid])).rows[0].expires_at.getTime()).toBe(renewed!.exp * 1000);
        await revokeSessions(member.id, first.sid, false);
        expect(await sessionFromHeaders(cookie(first.token))).toBeNull();
        expect(await renewSession(session!)).toBeNull();
        expect(await sessionFromHeaders(cookie(second.token))).not.toBeNull();
        await revokeSessions(member.id, second.sid, true);
        expect(await sessionFromHeaders(cookie(second.token))).toBeNull();
        // A well-formed token whose session row never existed is not a session.
        const forged = signSessionToken({ id: member.id, email: member.email, sid: id() });
        expect(await sessionFromHeaders(cookie(forged.token))).toBeNull();
    });

    const wrong = (email: string, caller?: Caller) => login(email, "Wrong-password-12", caller).then(() => "signed in", error => `${error.status} ${error.code} ${error.message.replace(/\d+ minutes|a minute/, "N")}`);
    const wrongOrRight = (email: string, tried: string) => login(email, tried).then(() => "signed in", error => `${error.status} ${error.code} ${error.message}`);
    const refused = "401 UNAUTHORIZED The email or password provided is incorrect.", paused = "429 RATE_LIMITED Too many sign-in attempts. Try again in N, or reset your password.";
    const state = async (user: Parameters<typeof lockStates>[0][number]) => (await lockStates([user])).get(user.email)!;

    it("holds back whoever guesses, says the same for an address without an account, and an administrator can lift it", async () => {
        const victim = await createUser({ email: `lock-${suffix}@synthetic.invalid`, password, role: "reader" });
        const answers = async (email: string) => { const seen = []; for (let attempt = 0; attempt <= LIMITS.pair.count; attempt++) seen.push(await wrong(email)); return seen; };
        const expected = [...Array(LIMITS.pair.count).fill(refused), paused];
        expect(await answers(victim.email)).toEqual(expected);
        expect(await answers(`nobody-${suffix}@synthetic.invalid`)).toEqual(expected);
        await expect(login(victim.email, password)).rejects.toMatchObject({ status: 429 });
        const held = await state(victim);
        expect(held.loginAttempts).toBe(LIMITS.pair.count); expect(new Date(held.lockUntil!).getTime()).toBeGreaterThan(Date.now() + (LIMITS.pair.minutes - 1) * 60000);
        expect(await unlockAccount(victim.email)).toBe(true); expect(await unlockAccount(`nobody-${suffix}@synthetic.invalid`)).toBe(false);
        expect(await state(victim)).toEqual({ loginAttempts: 0, lockUntil: null });
        await revokeSessions(victim.id, (await login(victim.email, password)).sid, true);
    });

    it("lets the owner in while strangers are held back, wherever the strangers come from", async () => {
        const owner = await createUser({ email: `owner-${suffix}@synthetic.invalid`, password, role: "reader" });
        const home = "203.0.113.10", { device } = await login(owner.email, password, { address: home, device: null });
        // One stranger uses up their own tries and nobody else's.
        for (let attempt = 0; attempt < LIMITS.pair.count; attempt++) expect(await wrong(owner.email, { address: "198.51.100.1", device: null })).toBe(refused);
        expect(await wrong(owner.email, { address: "198.51.100.1", device: null })).toBe(paused);
        expect((await login(owner.email, password, { address: "203.0.113.11", device: null })).user.id).toBe(owner.id);
        // Many addresses together are held back too, and the browser the owner has used still gets in.
        const answers = []; for (let n = 0; n < LIMITS.account.count + 5; n++) answers.push(await wrong(owner.email, { address: `198.51.100.${n + 10}`, device: null }));
        expect(answers.at(-1)).toBe(paused);
        await expect(login(owner.email, password, { address: "203.0.113.12", device: null })).rejects.toMatchObject({ status: 429 });
        const back = await login(owner.email, password, { address: home, device });
        expect(back.user.id).toBe(owner.id); expect(back.device).toBe(device);
        // That browser has a limit of its own, and a new password makes it a stranger.
        for (let attempt = 0; attempt < LIMITS.device.count; attempt++) expect(await wrong(owner.email, { address: home, device })).toBe(refused);
        expect(await wrong(owner.email, { address: home, device })).toBe(paused);
        await unlockAccount(owner.email);
        const changed = await completePasswordReset((await beginPasswordReset(owner.email))!.token, "Replacement-password-2");
        expect(changed.device).not.toBe(device);
        // Many wrong passwords from the owner's own network do not hold back a browser the account knows.
        for (let n = 0; n < LIMITS.address.count; n++) await take(signInAttempts(`neighbor-${n}-${suffix}@synthetic.invalid`, null, { address: home, device: null }), wait => wait).catch(() => undefined);
        expect(await wrong(owner.email, { address: home, device: null })).toBe(paused);
        expect((await login(owner.email, "Replacement-password-2", { address: home, device: changed.device })).user.id).toBe(owner.id);
        await database().query("UPDATE pact.attempts SET ends_at=now()-interval '1 second'");
        const again = await login(owner.email, "Replacement-password-2", { address: home, device });
        expect(again.device).not.toBe(device);
        // Dozens of real password checks: a slow machine needs more than the usual five seconds.
    }, 30000);

    it("limits one address across accounts, counts tries made at the same moment, and clears finished counts", async () => {
        const address = `2001:db8:${suffix.slice(0, 4)}:1`, answers = [];
        for (let n = 0; n <= LIMITS.address.count; n++) answers.push(await wrong(`spray-${n}-${suffix}@synthetic.invalid`, { address, device: null }));
        expect(answers.slice(0, -1).every(answer => answer === refused)).toBe(true); expect(answers.at(-1)).toBe(paused);
        const together = await Promise.all(Array.from({ length: 12 }, () => wrong(`burst-${suffix}@synthetic.invalid`)));
        expect(together.filter(answer => answer === refused)).toHaveLength(LIMITS.pair.count);
        await database().query("UPDATE pact.attempts SET ends_at=now()-interval '1 second'");
        expect(await wrong(`burst-${suffix}@synthetic.invalid`)).toBe(refused);
        expect((await housekeeping()).attempts).toBeGreaterThanOrEqual(LIMITS.address.count);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.attempts WHERE ends_at<=now()")).rows[0].n).toBe(0);
    }, 30000);

    it("does the same work for an address without an account", async () => {
        const cost = async (email: string) => { checks.costs.length = 0; await wrong(email); return [...checks.costs]; };
        const known = await cost(admin.email);
        expect(known).toHaveLength(1); expect(await cost(`nobody-at-all-${suffix}@synthetic.invalid`)).toEqual(known);
        await unlockAccount(admin.email);
    });

    it("lets a password change win over a sign-in or an account change that was still checking the old one", async () => {
        const target = await createUser({ email: `race-${suffix}@synthetic.invalid`, password, role: "reader" });
        const recover = async (next: string) => completePasswordReset((await beginPasswordReset(target.email))!.token, next);
        checks.during = () => updateUser(target.id, { password: "Changed-meanwhile-2" }, admin);
        expect(await wrongOrRight(target.email, password)).toBe(refused);
        const session = await login(target.email, "Changed-meanwhile-2");
        checks.during = () => recover("Recovered-meanwhile-3");
        await expect(updateUser(target.id, { password: "From-a-stolen-session-4", currentPassword: "Changed-meanwhile-2" }, target, session.sid)).rejects.toMatchObject({ status: 400, field: "currentPassword" });
        expect((await login(target.email, "Recovered-meanwhile-3")).user.id).toBe(target.id);
    });

    it("recognizes a signed-in browser at its next renewal, and again after the password changes", async () => {
        const target = await createUser({ email: `renew-${suffix}@synthetic.invalid`, password, role: "reader" });
        const session = (await sessionFromHeaders(cookie((await login(target.email, password)).token)))!;
        const mark = (await renewSession(session))!.device!;
        expect(mark).toMatch(/^[\w-]+\.[\w-]+$/); expect((await renewSession(session, mark))!.device).toBeNull();
        for (let attempt = 0; attempt <= LIMITS.pair.count; attempt++) await wrong(target.email);
        await expect(login(target.email, password)).rejects.toMatchObject({ status: 429 });
        expect((await login(target.email, password, { address: null, device: mark })).device).toBe(mark);
        await updateUser(target.id, { password: "Chosen-by-the-owner-3", currentPassword: password }, target, session.sid);
        expect((await renewSession(session, mark))!.device).toMatch(/^[\w-]+\.[\w-]+$/);
    });

    it("limits recovery emails to one mailbox", async () => {
        const ask = () => take(resetAttempts(`flood-${suffix}@synthetic.invalid`, null), wait => wait);
        for (let n = 0; n < LIMITS.resetEmail.count; n++) await ask();
        await expect(ask()).rejects.toMatchObject({ status: 429, message: "60 minutes" });
    });

    it("ends a session after its longest life, however often it is renewed", async () => {
        const session = await login(member.email, password), current = (await sessionFromHeaders(cookie(session.token)))!;
        const age = (days: number) => database().query("UPDATE users_sessions SET created_at=now()-make_interval(days=>$2) WHERE id=$1", [session.sid, days]);
        await age(SESSION_MAX_DAYS - 2);
        const last = (await renewSession(current))!;
        expect(last.exp * 1000 - Date.now()).toBeGreaterThan(1.9 * 86400_000); expect(last.exp * 1000 - Date.now()).toBeLessThanOrEqual(2 * 86400_000);
        expect(await sessionFromHeaders(cookie(last.token))).not.toBeNull();
        await age(SESSION_MAX_DAYS + 1);
        expect(await renewSession(current)).toBeNull(); expect(await sessionFromHeaders(cookie(last.token))).toBeNull();
        // An earlier release could renew past the limit, and may have left no start time. The limit holds for both.
        const old = await login(member.email, password), stored = (values: string) => database().query(`UPDATE users_sessions SET ${values} WHERE id=$1`, [old.sid]);
        await stored(`created_at=now()-interval '${SESSION_MAX_DAYS + 1} days'`);
        expect(await sessionFromHeaders(cookie(old.token))).toBeNull();
        await stored("created_at=NULL");
        expect(await renewSession((await sessionFromHeaders(cookie(old.token)))!)).not.toBeNull();
        expect((await database().query("SELECT created_at FROM users_sessions WHERE id=$1", [old.sid])).rows[0].created_at).not.toBeNull();
    });

    it("asks for the current password before a member changes their own email or password, and signs out the rest", async () => {
        const target = await createUser({ email: `self-${suffix}@synthetic.invalid`, password, role: "reader" });
        const here = await login(target.email, password), elsewhere = await login(target.email, password), link = (await beginPasswordReset(target.email))!;
        const next = "Chosen-by-the-owner-3", field = { status: 400, field: "currentPassword" };
        await expect(updateUser(target.id, { password: next }, target, here.sid)).rejects.toMatchObject(field);
        await expect(updateUser(target.id, { email: `moved-${suffix}@synthetic.invalid` }, target, here.sid)).rejects.toMatchObject(field);
        await expect(updateUser(target.id, { password: next, currentPassword: "Wrong-password-12" }, target, here.sid)).rejects.toMatchObject(field);
        // The same address again, or any other field, needs nothing.
        await updateUser(target.id, { email: target.email.toUpperCase(), displayName: "Self" }, target, here.sid);
        await updateUser(target.id, { password: next, currentPassword: password }, target, here.sid);
        expect(await sessionFromHeaders(cookie(here.token))).not.toBeNull(); expect(await sessionFromHeaders(cookie(elsewhere.token))).toBeNull();
        await expect(completePasswordReset(link.token, "From-an-old-link-4")).rejects.toMatchObject({ status: 403 });
        // An email change cancels a link too: it went to the old address.
        const old = (await beginPasswordReset(target.email))!;
        await updateUser(target.id, { email: `moved-${suffix}@synthetic.invalid`, currentPassword: next }, target, here.sid);
        await expect(completePasswordReset(old.token, "From-an-old-link-4")).rejects.toMatchObject({ status: 403 });
        // An administrator needs no password for someone else, and every session of that person ends.
        await updateUser(target.id, { password: "Set-by-an-admin-5" }, admin, "another-session");
        expect(await sessionFromHeaders(cookie(here.token))).toBeNull();
        for (let n = 0; n < LIMITS.confirm.count; n++) await expect(updateUser(target.id, { password: next, currentPassword: "Wrong-password-12" }, target)).rejects.toMatchObject(field);
        await expect(updateUser(target.id, { password: next, currentPassword: "Set-by-an-admin-5" }, target)).rejects.toMatchObject({ status: 429 });
    });

    it("disables accounts immediately and keeps protected fields administrator-only", async () => {
        const target = await createUser({ email: `disable-${suffix}@synthetic.invalid`, password, role: "reader" });
        const session = await login(target.email, password);
        const self = (await getUser(target.id))!;
        await expect(updateUser(target.id, { role: "admin" }, self)).rejects.toMatchObject({ status: 403 });
        await expect(updateUser(target.id, { sectionScopes: ["agent-rules"] }, self)).rejects.toMatchObject({ status: 403 });
        await expect(updateUser(target.id, { disabled: false }, self)).rejects.toMatchObject({ status: 403 });
        await expect(updateUser(admin.id, { displayName: "x" }, self)).rejects.toMatchObject({ status: 403 });
        expect((await updateUser(target.id, { displayName: "Renamed", avatar: "data:image/png;base64,iVBORw0KGgo=" }, self)).displayName).toBe("Renamed");
        await expect(updateUser(target.id, { avatar: "data:text/html;base64,AAAA" }, self)).rejects.toMatchObject({ status: 400 });
        await expect(updateUser(target.id, { handle: member.handle! }, self)).rejects.toMatchObject({ status: 400 });
        expect((await getUser(target.id))!.role).toBe("reader");
        const asAdmin = (await getUser(admin.id))!;
        const promoted = await updateUser(target.id, { role: "editor", sectionScopes: ["branding", "roadmap"] }, asAdmin);
        expect(promoted.role).toBe("editor"); expect(promoted.sectionScopes).toEqual(["branding", "roadmap"]);
        expect((await sessionFromHeaders(cookie(session.token)))?.user.role).toBe("editor");
        await updateUser(target.id, { disabled: true }, asAdmin);
        expect(await sessionFromHeaders(cookie(session.token))).toBeNull();
        await expect(login(target.email, password)).rejects.toMatchObject({ status: 401 });
        await expect(updateUser(target.id, { displayName: "still disabled" }, (await getUser(target.id))!)).rejects.toMatchObject({ status: 403 });
        await expect(createUser({ email: target.email, password, role: "reader" })).rejects.toMatchObject({ status: 400 });
        await expect(createUser({ email: `weak-${suffix}@synthetic.invalid`, password: "short", role: "reader" })).rejects.toMatchObject({ status: 400 });
    });

    it("recovers a password with a one-hour token and keeps the last administrator", async () => {
        const target = await createUser({ email: `reset-${suffix}@synthetic.invalid`, password, role: "reader" });
        expect(await beginPasswordReset(`nobody-${suffix}@synthetic.invalid`)).toBeNull();
        const reset = (await beginPasswordReset(target.email))!;
        expect(reset.token).toMatch(/^[0-9a-f]{40}$/);
        // The database holds only a hash of it, which is not a token itself.
        const stored = (await database().query("SELECT reset_password_token AS token FROM users WHERE id=$1", [target.id])).rows[0].token as string;
        expect(stored).not.toContain(reset.token); await expect(completePasswordReset(stored, "Replacement-password-2")).rejects.toMatchObject({ status: 403 });
        const before = await login(target.email, password);
        await expect(completePasswordReset(reset.token, "short")).rejects.toMatchObject({ status: 400 });
        await expect(completePasswordReset("0".repeat(40), "Replacement-password-2")).rejects.toMatchObject({ status: 403 });
        const signedIn = await completePasswordReset(reset.token, "Replacement-password-2");
        expect(signedIn.user.id).toBe(target.id);
        expect(await sessionFromHeaders(cookie(signedIn.token))).not.toBeNull(); expect(await sessionFromHeaders(cookie(before.token))).toBeNull();
        await expect(completePasswordReset(reset.token, "Replacement-password-3")).rejects.toMatchObject({ status: 403 });
        await expect(login(target.email, password)).rejects.toMatchObject({ status: 401 });
        expect((await login(target.email, "Replacement-password-2")).user.id).toBe(target.id);
        await expect(createFirstAdmin(`first-${suffix}@synthetic.invalid`, "Bootstrap-password-12345")).rejects.toMatchObject({ status: 403 });
        const otherAdmins = Number((await database().query("SELECT count(*)::int AS n FROM users WHERE role='admin' AND NOT COALESCE(disabled,false) AND id<>$1", [admin.id])).rows[0].n);
        if (!otherAdmins) await expect(deleteUser(admin.id)).rejects.toMatchObject({ status: 400 });
        const deleted = await deleteUser(target.id);
        expect(deleted.id).toBe(target.id); expect(await getUser(target.id)).toBeNull();
    });
});

describe.skipIf(!enabled)("member form errors name their field", () => {
    const suffix = id().slice(0, 8);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("stores @handles lowercase, accepts generated passwords and names the refused field", async () => {
        const generated = "v_sTQVrCtt8EFPCQAmL9";
        const created = await createUser({ email: `field-${suffix}@synthetic.invalid`, password: generated, role: "reader", handle: `@Field-${suffix}` });
        expect(created.handle).toBe(`field-${suffix}`);
        expect((await login(created.email, generated)).user.id).toBe(created.id);
        const refused = (input: Record<string, unknown>, field: string) => expect(createUser({ email: `other-${suffix}@synthetic.invalid`, password: generated, ...input })).rejects.toMatchObject({ status: 400, field });
        await refused({ handle: "field_bad" }, "handle");
        await refused({ handle: `field-${suffix}` }, "handle");
        await refused({ email: created.email }, "email");
        await refused({ password: "short" }, "password");
        await expect(updateUser(created.id, { handle: "Not Valid" }, created)).rejects.toMatchObject({ field: "handle" });
        await deleteUser(created.id);
    });
});

describe.skipIf(!enabled)("every member has a handle", () => {
    const suffix = id().replaceAll("-", "").slice(0, 6);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("chooses one for a new member, avoids clashes and replaces a cleared one", async () => {
        const first = await createUser({ email: `quinn${suffix}.one@synthetic.invalid`, password, role: "reader", displayName: `Quinn${suffix} One` });
        expect(first.handle).toBe(`quinn${suffix}`);
        // The first name is taken, so the start of the email address is next, then the whole name.
        const second = await createUser({ email: `qa${suffix}@synthetic.invalid`, password, role: "reader", displayName: `Quinn${suffix} Two` });
        expect(second.handle).toBe(`qa${suffix}`);
        const third = await createUser({ email: `quinn${suffix}@synthetic.invalid`, password, role: "reader", displayName: `Quinn${suffix}` });
        expect(third.handle).toBe(`quinn${suffix}-2`);
        const cleared = await updateUser(first.id, { handle: "" }, first);
        expect(cleared.handle).toBe(`quinn${suffix}`);
        for (const user of [first, second, third]) await deleteUser(user.id);
    });

    it("backfills members who have none, by the same rule, and leaves existing handles alone", async () => {
        const insert = async (email: string, displayName: string | null, handle: string | null) =>
            (await database().query("INSERT INTO public.users(email,role,disabled,display_name,handle) VALUES($1,'reader',false,$2,$3) RETURNING id", [email, displayName, handle])).rows[0].id as number;
        const kept = await insert(`kept${suffix}@synthetic.invalid`, `Jess${suffix}`, `jess${suffix}`);
        const jordan = await insert(`jordan${suffix}.r@synthetic.invalid`, `Jess${suffix} Rivera`, null);
        const noName = await insert(`sam${suffix}.lee@synthetic.invalid`, null, "");
        const accent = await insert(`zz${suffix}@synthetic.invalid`, `Zoë${suffix}`, null);
        await database().query((await readFile(new URL("../migrations/0030-member-handles.sql", import.meta.url), "utf8")));
        const handles = Object.fromEntries((await database().query("SELECT id,handle FROM public.users WHERE id=ANY($1::int[])", [[kept, jordan, noName, accent]])).rows.map(row => [row.id, row.handle]));
        expect(handles[kept]).toBe(`jess${suffix}`);
        expect(handles[jordan]).toBe(`jordan${suffix}`);
        expect(handles[noName]).toBe(`sam${suffix}`);
        expect(handles[accent]).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
        await database().query("DELETE FROM public.users WHERE id=ANY($1::int[])", [[kept, jordan, noName, accent]]);
    });
});
