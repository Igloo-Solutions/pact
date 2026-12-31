import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { HttpError } from "@/lib/errors";
import { sessionSecret } from "@/lib/secrets";
import { database, type Transaction } from "../db";

/** How often someone may try a password or ask for a recovery email.
 *
 *  Nothing here locks an account. Wrong passwords are counted against the browser or the network address they
 *  come from, so a stranger who guesses at someone's password slows down only themselves. A browser that has
 *  signed in to the account before carries a signed cookie and is counted on its own and nowhere else, so it still
 *  gets in while strangers are held back, at its own network address too. The same rules run for an address with no account, so the answer never tells
 *  which addresses have one.
 *
 *  An attempt is counted before the password is checked, so many at once cannot slip past the limit. */
type Queryable = Pick<Transaction, "query">;
export const LIMITS = {
    /** One known browser, or one address, trying one account. */
    device: { count: 5, minutes: 10 }, pair: { count: 5, minutes: 10 },
    /** Everyone without a known browser trying one account, from any number of addresses. */
    account: { count: 20, minutes: 10 },
    /** One address trying any accounts from browsers those accounts do not know. Generous, because an office can share one. */
    address: { count: 50, minutes: 10 },
    /** Confirming a password while signed in. */
    confirm: { count: 5, minutes: 10 },
    /** Recovery emails to one mailbox, and asked for from one address. */
    resetEmail: { count: 3, minutes: 60 }, resetAddress: { count: 20, minutes: 60 },
} as const;
type Kind = keyof typeof LIMITS;
export type Attempt = { kind: Kind; bucket: string; subject: string | null };
export type Caller = { address: string | null; device: string | null };

const keyed = (...parts: string[]) => createHmac("sha256", sessionSecret()).update(`pact-attempts\0${parts.join("\0")}`).digest("base64url");
export const subjectOf = (email: string) => keyed("subject", email);
const attempt = (kind: Kind, parts: string[], email?: string): Attempt => ({ kind, bucket: `${kind}:${keyed(kind, ...parts)}`, subject: email === undefined ? null : subjectOf(email) });

let reported = "";
/** The header the operator named. A name no header can have counts as none, because asking for it would throw and
 *  stop every sign-in. */
function addressHeader(): string | null {
    const name = process.env.PACT_CLIENT_ADDRESS_HEADER?.trim();
    if (!name) return null;
    if (/^[\w!#$%&'*+.^`|~-]+$/.test(name)) return name;
    if (reported !== name) { reported = name; console.error(JSON.stringify({ event: "accounts.address_header_ignored", reason: "PACT_CLIENT_ADDRESS_HEADER is not a header name" })); }
    return null;
}

/** The network address behind a request, or null when the deployment has not said which header its ingress
 *  sets. Without one, every caller would look the same or could name any address they like. */
export function callerAddress(headers: Headers): string | null {
    const header = addressHeader();
    const value = header ? headers.get(header)?.trim().toLowerCase() : null;
    if (!value) return null;
    if (isIP(value) === 4) return value;
    if (isIP(value) !== 6) return null;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
    if (mapped) return mapped[1];
    // One IPv6 customer holds at least a /64, so the first four groups are what tells callers apart.
    const [head, tail] = value.split("%")[0].split("::");
    const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
    const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, "")).join(":");
}

const wait = (endsAt: Date) => { const minutes = Math.max(1, Math.ceil((endsAt.getTime() - Date.now()) / 60_000)); return minutes === 1 ? "a minute" : `${minutes} minutes`; };

/** Count one try in each bucket, in order, and refuse at the first that is over its limit. */
export async function take(attempts: Attempt[], refusal: (wait: string) => string, client: Queryable = database()): Promise<void> {
    for (const { kind, bucket, subject } of attempts) {
        const limit = LIMITS[kind];
        const row = (await client.query(`INSERT INTO pact.attempts AS a(bucket,subject,count,ends_at) VALUES($1,$2,1,now()+make_interval(mins=>$3))
            ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN a.ends_at<=now() THEN 1 ELSE a.count+1 END,ends_at=CASE WHEN a.ends_at<=now() THEN excluded.ends_at ELSE a.ends_at END
            RETURNING count,ends_at`, [bucket, subject, limit.minutes])).rows[0] as { count: number; ends_at: Date };
        if (row.count > limit.count) throw new HttpError(429, "RATE_LIMITED", refusal(wait(new Date(row.ends_at))));
    }
}

/** A try that succeeded: forget the caller's own failures and take this one back from the shared counts. */
export async function settle(attempts: Attempt[], client: Queryable = database()): Promise<void> {
    const own = attempts.filter(({ kind }) => kind === "device" || kind === "pair" || kind === "confirm").map(({ bucket }) => bucket);
    const shared = attempts.map(({ bucket }) => bucket).filter(bucket => !own.includes(bucket));
    if (own.length) await client.query("DELETE FROM pact.attempts WHERE bucket=ANY($1)", [own]);
    if (shared.length) await client.query("UPDATE pact.attempts SET count=GREATEST(count-1,0) WHERE bucket=ANY($1)", [shared]);
}

/** Everything counted against one account, whoever did it: an administrator's unlock, or a finished recovery. */
export async function forget(email: string, client: Queryable = database()): Promise<void> {
    await client.query("DELETE FROM pact.attempts WHERE subject=$1", [subjectOf(email)]);
}

/** Failed sign-ins now counted against each account, and until when any of the callers is held back. */
export async function attemptState(emails: string[]): Promise<Map<string, { loginAttempts: number; lockUntil: string | null }>> {
    const bySubject = new Map(emails.map(email => [subjectOf(email), email]));
    const state = new Map(emails.map(email => [email, { loginAttempts: 0, lockUntil: null as string | null }]));
    const rows = (await database().query("SELECT bucket,subject,count,ends_at FROM pact.attempts WHERE subject=ANY($1) AND ends_at>now()", [[...bySubject.keys()]])).rows as { bucket: string; subject: string; count: number; ends_at: Date }[];
    for (const row of rows) {
        const kind = row.bucket.slice(0, row.bucket.indexOf(":")) as Kind, entry = state.get(bySubject.get(row.subject)!);
        if (!entry || (kind !== "device" && kind !== "pair" && kind !== "account")) continue;
        // The account count repeats what each address already counted, so it only says whether newcomers are held back.
        if (kind !== "account") entry.loginAttempts += Math.min(row.count, LIMITS[kind].count);
        const until = new Date(row.ends_at).toISOString();
        if (row.count >= LIMITS[kind].count && (!entry.lockUntil || until > entry.lockUntil)) entry.lockUntil = until;
    }
    return state;
}

/** The buckets one sign-in counts against. `salt` is the account's, or null when there is no such account. */
export function signInAttempts(email: string, salt: string | null, caller: Caller): Attempt[] {
    if (isKnown(email, salt, caller)) return [attempt("device", [caller.device!], email)];
    return [...(caller.address ? [attempt("address", [caller.address])] : []), attempt("pair", [email, caller.address ?? ""], email), attempt("account", [email], email)];
}
/** Whether this browser has signed in to the account with its current email and password before. */
export const isKnown = (email: string, salt: string | null, caller: Pick<Caller, "device">): boolean => !!salt && !!caller.device && deviceKnows(caller.device, email, salt);
export const confirmAttempts = (userId: number): Attempt[] => [attempt("confirm", [String(userId)])];
export const resetAttempts = (email: string, address: string | null): Attempt[] => [...(address ? [attempt("resetAddress", [address])] : []), attempt("resetEmail", [email], email)];

/** The cookie value that marks a browser as having signed in to this account. The salt is part of it, so a new
 *  password makes every browser a stranger again, including one that only knew the old password. */
const deviceMark = (nonce: string, email: string, salt: string) => createHmac("sha256", sessionSecret()).update(`pact-device\0${nonce}\0${email}\0${salt}`).digest("base64url");
export function deviceToken(email: string, salt: string): string {
    const nonce = randomBytes(16).toString("base64url");
    return `${nonce}.${deviceMark(nonce, email, salt)}`;
}
export function deviceKnows(token: string, email: string, salt: string): boolean {
    const [nonce, mark, extra] = token.split(".");
    if (!nonce || !mark || extra !== undefined) return false;
    const expected = Buffer.from(deviceMark(nonce, email, salt)), supplied = Buffer.from(mark);
    return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
