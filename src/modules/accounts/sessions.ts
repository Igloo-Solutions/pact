import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SectionScope, UserRole } from "@/lib/auth-types";
import { HttpError } from "@/lib/errors";
import { database, transaction, type Transaction } from "../db";
import { deviceToken, forget, isKnown, settle, signInAttempts, take, type Caller } from "./attempts";
import { assertRoom, hashPassword, validatePassword, verifyNobody, verifyPassword } from "./passwords";
import { SESSION_LIFETIME_SECONDS, SESSION_MAX_DAYS, signSessionToken, tokenFromHeaders, verifySessionToken } from "./tokens";

/** Account lifecycle: sign-in, session rows, renewal, single and all-session sign-out and password
 *  recovery. `attempts.ts` limits how often a password can be tried. */
export const RESET_TOKEN_MINUTES = 60;

export type SessionUser = {
    id: number; email: string; role: UserRole; disabled: boolean;
    displayName: string | null; avatar: string | null; handle: string | null;
    sectionScopes: SectionScope[]; createdAt: string; updatedAt: string;
};
export type AuthenticatedSession = { user: SessionUser; sid: string; exp: number };

type Queryable = Pick<Transaction, "query">;
export const USER_SELECT = `u.id,u.email,u.role::text AS role,COALESCE(u.disabled,false) AS disabled,u.display_name,u.avatar,u.handle,u.created_at,u.updated_at,
    COALESCE((SELECT array_agg(s.value::text ORDER BY s."order") FROM public.users_section_scopes s WHERE s.parent_id=u.id AND s.value IS NOT NULL),'{}') AS section_scopes`;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value == null ? null : String(value);

export function publicUser(row: Record<string, unknown>): SessionUser {
    return {
        id: Number(row.id), email: String(row.email), role: (row.role as UserRole) ?? "reader", disabled: Boolean(row.disabled),
        displayName: (row.display_name as string | null) ?? null, avatar: (row.avatar as string | null) ?? null, handle: (row.handle as string | null) ?? null,
        sectionScopes: (row.section_scopes as SectionScope[] | null) ?? [], createdAt: iso(row.created_at) ?? "", updatedAt: iso(row.updated_at) ?? "",
    };
}

export async function loadUserById(client: Queryable, id: number | string): Promise<SessionUser | null> {
    const row = (await client.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id::text=$1`, [String(id)])).rows[0];
    return row ? publicUser(row) : null;
}

/** Identity for a browser request: a valid token whose session row still exists, has not expired and began less than
 *  SESSION_MAX_DAYS ago. */
export async function sessionFromHeaders(headers: Headers, client: Queryable = database()): Promise<AuthenticatedSession | null> {
    const token = tokenFromHeaders(headers);
    if (!token) return null;
    const claims = verifySessionToken(token);
    if (!claims) return null;
    const row = (await client.query(`SELECT ${USER_SELECT} FROM public.users u JOIN public.users_sessions s ON s._parent_id=u.id WHERE u.id=$1 AND s.id=$2 AND s.expires_at>now()
        AND (s.created_at IS NULL OR s.created_at>now()-make_interval(days=>$3))`, [claims.id, claims.sid, SESSION_MAX_DAYS])).rows[0];
    if (!row) return null;
    return { user: publicUser(row), sid: claims.sid, exp: claims.exp };
}

async function openSession(tx: Queryable, user: SessionUser): Promise<{ token: string; exp: number; sid: string }> {
    const sid = randomUUID();
    const { token, exp } = signSessionToken({ id: user.id, email: user.email, sid });
    await tx.query(`INSERT INTO public.users_sessions(_order,_parent_id,id,created_at,expires_at) VALUES((SELECT COALESCE(max(_order),0)+1 FROM public.users_sessions WHERE _parent_id=$1),$1,$2,now(),$3)`, [user.id, sid, new Date(exp * 1000)]);
    return { token, exp, sid };
}

/** `device` is the value of the cookie that lets this browser be told apart from strangers next time. */
export type LoginResult = { user: SessionUser; token: string; exp: number; sid: string; device: string };
const WRONG = "The email or password provided is incorrect.";

export async function login(emailInput: unknown, password: unknown, caller: Caller = { address: null, device: null }): Promise<LoginResult> {
    const email = typeof emailInput === "string" ? emailInput.toLowerCase().trim() : "";
    if (!email) throw new HttpError(400, "VALIDATION_ERROR", "Email is required");
    if (typeof password !== "string" || !password.trim()) throw new HttpError(400, "VALIDATION_ERROR", "Password is required");
    const row = (await database().query(`SELECT ${USER_SELECT},u.salt,u.hash FROM public.users u WHERE lower(u.email)=$1`, [email])).rows[0];
    // The same steps run whether or not the address has an account: same limits, same wording, same work.
    const known = isKnown(email, row?.salt ?? null, caller), attempts = signInAttempts(email, row?.salt ?? null, caller);
    assertRoom(known);
    await take(attempts, wait => `Too many sign-in attempts. Try again in ${wait}, or reset your password.`);
    const valid = row ? await verifyPassword(password, row.salt, row.hash, known) : await verifyNobody(password);
    if (!valid) throw new HttpError(401, "UNAUTHORIZED", WRONG);
    if (row.disabled) throw new HttpError(401, "UNAUTHORIZED", "Account unavailable");
    return transaction(async tx => {
        // The password may have changed while it was being checked; the lock makes that change and this session take turns.
        const current = (await tx.query("SELECT hash,COALESCE(disabled,false) AS disabled FROM public.users WHERE id=$1 FOR UPDATE", [row.id])).rows[0];
        if (!current || current.disabled || current.hash !== row.hash) throw new HttpError(401, "UNAUTHORIZED", WRONG);
        await settle(attempts, tx);
        const user = publicUser(row);
        return { user, ...await openSession(tx, user), device: known ? caller.device! : deviceToken(email, row.salt) };
    });
}

/** Renew only the existing session row. The conditional update cannot recreate a signed-out session:
 *  a concurrent sign-out either removes the row afterward or makes this update touch zero rows.
 *  Renewal stops at SESSION_MAX_DAYS after sign-in. A signed-in browser that the account does not know yet, because it
 *  signed in before PACT kept track or the password has changed since, gets its mark here as `device`. */
export async function renewSession(session: AuthenticatedSession, device: string | null = null): Promise<{ token: string; exp: number; device: string | null } | null> {
    const row = (await database().query(`UPDATE public.users_sessions s SET created_at=COALESCE(s.created_at,now()),expires_at=LEAST($3::timestamptz,COALESCE(s.created_at,now())+make_interval(days=>$4)) FROM public.users u
        WHERE s._parent_id=u.id AND u.id=$1 AND NOT COALESCE(u.disabled,false) AND s.id=$2 AND s.expires_at>now() RETURNING s.expires_at,lower(u.email) AS email,u.salt`,
        [session.user.id, session.sid, new Date((Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS) * 1000), SESSION_MAX_DAYS])).rows[0];
    const exp = row ? Math.floor(new Date(row.expires_at).getTime() / 1000) : 0;
    if (exp * 1000 <= Date.now()) return null;
    const mark = row.salt && !isKnown(row.email, row.salt, { device }) ? deviceToken(row.email, row.salt) : null;
    return { ...signSessionToken({ id: session.user.id, email: session.user.email, sid: session.sid }, Date.now(), exp), device: mark };
}

export async function revokeSessions(userId: number, sid: string, allSessions: boolean): Promise<void> {
    await database().query("DELETE FROM public.users_sessions WHERE _parent_id=$1 AND ($3::boolean OR id=$2)", [userId, sid, allSessions]);
}

/** End every session a member has, except `keep` when it is the one making the change. */
export async function revokeAllSessions(client: Queryable, userId: number, keep: string | null = null): Promise<void> {
    await client.query("DELETE FROM public.users_sessions WHERE _parent_id=$1 AND ($2::text IS NULL OR id<>$2)", [userId, keep]);
}

const storedToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** Password recovery: a 20-byte hex token valid for an hour. Only its hash is stored, so reading the database
 *  does not let anyone take over an account. An unknown or disabled address gives null and no error, so the
 *  response does not reveal which emails have accounts. */
export async function beginPasswordReset(emailInput: unknown): Promise<{ token: string; user: SessionUser } | null> {
    const email = typeof emailInput === "string" ? emailInput.toLowerCase().trim() : "";
    if (!email) throw new HttpError(400, "VALIDATION_ERROR", "Missing email.");
    const token = randomBytes(20).toString("hex");
    const row = (await database().query(`UPDATE public.users u SET reset_password_token=$2,reset_password_expiration=now()+make_interval(mins=>$3),updated_at=now() WHERE lower(u.email)=$1 AND NOT COALESCE(u.disabled,false) RETURNING ${USER_SELECT}`, [email, storedToken(token), RESET_TOKEN_MINUTES])).rows[0];
    return row ? { token, user: publicUser(row) } : null;
}

export async function completePasswordReset(tokenInput: unknown, password: unknown): Promise<LoginResult> {
    if (typeof tokenInput !== "string" || !/^[0-9a-f]{40}$/.test(tokenInput)) throw new HttpError(403, "FORBIDDEN", "Token is either invalid or has expired.");
    const problem = validatePassword(password);
    if (problem) throw new HttpError(400, "VALIDATION_ERROR", problem);
    return transaction(async tx => {
        const row = (await tx.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.reset_password_token=$1 AND u.reset_password_expiration>now() FOR UPDATE`, [storedToken(tokenInput)])).rows[0];
        if (!row) throw new HttpError(403, "FORBIDDEN", "Token is either invalid or has expired.");
        if (row.disabled) throw new HttpError(403, "FORBIDDEN", "Account unavailable");
        const { salt, hash } = await hashPassword(password as string);
        await tx.query("UPDATE public.users SET salt=$2,hash=$3,reset_password_token=NULL,reset_password_expiration=NULL,updated_at=now() WHERE id=$1", [row.id, salt, hash]);
        // Whoever knew the old password may still be signed in with it.
        await revokeAllSessions(tx, row.id);
        const user = publicUser(row), email = user.email.toLowerCase();
        await forget(email, tx);
        return { user, ...await openSession(tx, user), device: deviceToken(email, salt) };
    });
}

export async function unlockAccount(emailInput: unknown): Promise<boolean> {
    const email = typeof emailInput === "string" ? emailInput.toLowerCase().trim() : "";
    if (!email) throw new HttpError(400, "VALIDATION_ERROR", "Missing email.");
    await forget(email);
    return !!(await database().query("SELECT 1 FROM public.users WHERE lower(email)=$1", [email])).rowCount;
}
