import { z } from "zod";
import { sectionScopesSchema, userRoleSchema } from "@/lib/auth-types";
import { HttpError } from "@/lib/errors";
import { database, transaction, type Transaction } from "../db";
import { chooseHandle, handleSchema, handleTaken } from "../handles";
import { attemptState, confirmAttempts, settle, take } from "./attempts";
import { hashPassword, validatePassword, verifyPassword } from "./passwords";
import { USER_SELECT, publicUser, revokeAllSessions, type SessionUser } from "./sessions";

/** Member administration: the account records that were previously the generated users
 *  collection. Field permissions are the same: only an administrator sets role, section scopes
 *  or the disabled flag; a member edits their own profile, email and password. Writes that carry a
 *  protected field from a non-administrator are refused whole with 403 rather than silently
 *  trimmed. IDs are the existing serial integers, so assignments, actor strings, votes, sponsors
 *  and approvals keep pointing at the same people. */
const avatarSchema = z.string().max(40000, "Avatar images must stay under 40,000 characters; choose a smaller image")
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, "Avatar must be a PNG, JPEG or WebP data URL");
const emailSchema = z.string().trim().toLowerCase().min(3).max(254).email("Enter a valid email address");

export const userWriteSchema = z.object({
    email: emailSchema.optional(),
    password: z.string().optional(),
    /** The member's own current password, asked for when they change their email or password. Never stored. */
    currentPassword: z.string().max(1000).optional(),
    role: userRoleSchema.optional(),
    sectionScopes: sectionScopesSchema.optional(),
    disabled: z.boolean().optional(),
    displayName: z.string().trim().max(80, "Display names stay under 80 characters").nullable().optional(),
    avatar: z.union([avatarSchema, z.literal("")]).nullable().optional(),
    handle: z.union([z.literal(""), handleSchema]).nullable().optional(),
});
export type UserWrite = z.infer<typeof userWriteSchema>;
export const PROTECTED_FIELDS = ["role", "sectionScopes", "disabled"] as const;

export type UserPage = { docs: SessionUser[]; totalDocs: number; limit: number; page: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };

function parseWrite(input: unknown): UserWrite {
    const result = userWriteSchema.safeParse(input ?? {});
    if (!result.success) { const issue = result.error.issues[0]; throw new HttpError(400, "VALIDATION_ERROR", issue?.message ?? "Invalid member data", issue?.path[0]?.toString()); }
    return result.data;
}

export async function listUsers({ limit = 100, page = 1 }: { limit?: number; page?: number } = {}): Promise<UserPage> {
    const size = Math.min(Math.max(Number(limit) || 100, 1), 500), current = Math.max(Number(page) || 1, 1);
    const total = Number((await database().query("SELECT count(*)::int AS n FROM public.users")).rows[0].n);
    const rows = (await database().query(`SELECT ${USER_SELECT} FROM public.users u ORDER BY u.id LIMIT $1 OFFSET $2`, [size, (current - 1) * size])).rows;
    const totalPages = Math.max(Math.ceil(total / size), 1);
    return { docs: rows.map(publicUser), totalDocs: total, limit: size, page: current, totalPages, hasNextPage: current < totalPages, hasPrevPage: current > 1 };
}

export async function countUsers(client: Pick<Transaction, "query"> = database()): Promise<number> {
    return Number((await client.query("SELECT count(*)::int AS n FROM public.users")).rows[0].n);
}

export async function getUser(id: number | string): Promise<SessionUser | null> {
    const row = (await database().query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id::text=$1`, [String(id)])).rows[0];
    return row ? publicUser(row) : null;
}

async function writeSectionScopes(tx: Transaction, userId: number, scopes: readonly string[]) {
    await tx.query("DELETE FROM public.users_section_scopes WHERE parent_id=$1", [userId]);
    for (const [index, value] of scopes.entries()) await tx.query('INSERT INTO public.users_section_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, userId, value]);
}

async function assertHandleFree(tx: Transaction, handle: string | null | undefined, userId?: number) {
    if (!handle) return;
    if (await handleTaken(handle, { userId: userId == null ? undefined : String(userId) }, tx)) throw new HttpError(400, "VALIDATION_ERROR", "This handle is already used by a member, agent or team", "handle");
}

function uniqueViolation(error: unknown): HttpError | null {
    if (!error || typeof error !== "object" || (error as { code?: string }).code !== "23505") return null;
    const constraint = String((error as { constraint?: string }).constraint ?? "");
    return constraint.includes("handle") ? new HttpError(400, "VALIDATION_ERROR", "This handle is already used by a member or agent", "handle") : new HttpError(400, "VALIDATION_ERROR", "A member with this email already exists", "email");
}

/** Create a member. Only administrators call this; the first-administrator bootstrap uses `createFirstAdmin`. */
export async function createUser(input: unknown): Promise<SessionUser> {
    const data = parseWrite(input);
    if (!data.email) throw new HttpError(400, "VALIDATION_ERROR", "Email is required", "email");
    const problem = validatePassword(data.password);
    if (problem) throw new HttpError(400, "VALIDATION_ERROR", problem, "password");
    return insertUser(data as UserWrite & { email: string; password: string });
}

async function insertUser(data: UserWrite & { email: string; password: string }): Promise<SessionUser> {
    const { salt, hash } = await hashPassword(data.password);
    try {
        return await transaction(async tx => {
            await assertHandleFree(tx, data.handle || null);
            // A member added without a handle gets one, so they can be @mentioned from the start.
            const handle = data.handle || await chooseHandle(tx, { displayName: data.displayName, email: data.email });
            const row = (await tx.query(`INSERT INTO public.users(email,role,disabled,display_name,avatar,handle,salt,hash,login_attempts) VALUES($1,$2,$3,$4,$5,$6,$7,$8,0) RETURNING id`,
                [data.email, data.role ?? "reader", data.disabled ?? false, data.displayName || null, data.avatar || null, handle, salt, hash])).rows[0];
            await writeSectionScopes(tx, row.id, data.sectionScopes ?? []);
            return publicUser((await tx.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id=$1`, [row.id])).rows[0]);
        });
    } catch (error) {
        const duplicate = uniqueViolation(error);
        if (duplicate) throw duplicate;
        throw error;
    }
}

/** Bootstrap the first administrator on an empty installation. Refuses once any account exists. */
export async function createFirstAdmin(email: string, password: string): Promise<SessionUser> {
    const data = parseWrite({ email, password, role: "admin" });
    const problem = validatePassword(password);
    if (problem) throw new HttpError(400, "VALIDATION_ERROR", problem, "password");
    return transaction(async tx => {
        await tx.query("LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE");
        if (await countUsers(tx)) throw new HttpError(403, "FORBIDDEN", "Accounts already exist; sign in as an administrator to add members");
        const { salt, hash } = await hashPassword(password);
        const handle = await chooseHandle(tx, { email: data.email! });
        const row = (await tx.query("INSERT INTO public.users(email,role,disabled,salt,hash,login_attempts,handle) VALUES($1,'admin',false,$2,$3,0,$4) RETURNING id", [data.email, salt, hash, handle])).rows[0];
        return publicUser((await tx.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id=$1`, [row.id])).rows[0]);
    });
}

/** Changing your own email or password takes the current password, so an unattended or stolen session cannot be
 *  turned into the account itself. An administrator changing someone else's does not need it. Returns the stored
 *  hash it was checked against. */
async function confirmOwnPassword(id: number, supplied: string | undefined): Promise<string> {
    if (!supplied) throw new HttpError(400, "VALIDATION_ERROR", "Enter your current password to change your email or password", "currentPassword");
    const attempts = confirmAttempts(id);
    await take(attempts, wait => `Too many attempts. Try again in ${wait}.`);
    const row = (await database().query("SELECT salt,hash FROM public.users WHERE id=$1", [id])).rows[0];
    if (!row || !await verifyPassword(supplied, row.salt, row.hash, true)) throw new HttpError(400, "VALIDATION_ERROR", "Your current password is not correct", "currentPassword");
    await settle(attempts);
    return row.hash;
}

/** Update a member. `actor` is the signed-in person and `sid` their session; the field rules above decide what
 *  they may change. A new password ends the member's other sessions, and a new email or password cancels a
 *  recovery link that is still waiting. */
export async function updateUser(id: number | string, input: unknown, actor: SessionUser, sid: string | null = null): Promise<SessionUser> {
    if (!/^\d{1,10}$/.test(String(id))) throw new HttpError(404, "NOT_FOUND", "Not Found");
    const raw = (input ?? {}) as Record<string, unknown>;
    const isAdmin = actor.role === "admin" && !actor.disabled;
    const isSelf = String(actor.id) === String(id) && !actor.disabled;
    if (!isAdmin && !isSelf) throw new HttpError(403, "FORBIDDEN", "You are not allowed to perform this action.");
    if (!isAdmin && PROTECTED_FIELDS.some(field => Object.hasOwn(raw, field))) throw new HttpError(403, "FORBIDDEN", "You are not allowed to perform this action.");
    const data = parseWrite(raw);
    if (data.password !== undefined) {
        const problem = validatePassword(data.password);
        if (problem) throw new HttpError(400, "VALIDATION_ERROR", problem, "password");
    }
    const newEmail = data.email !== undefined && data.email !== (await getUser(id))?.email.toLowerCase();
    const confirmed = isSelf && (data.password !== undefined || newEmail) ? await confirmOwnPassword(actor.id, data.currentPassword) : null;
    try {
        return await transaction(async tx => {
            const existing = (await tx.query(`SELECT ${USER_SELECT},u.hash FROM public.users u WHERE u.id::text=$1 FOR UPDATE`, [String(id)])).rows[0];
            if (!existing) throw new HttpError(404, "NOT_FOUND", "Not Found");
            // A recovery that finished while the password was being checked wins over this change.
            if (confirmed !== null && existing.hash !== confirmed) throw new HttpError(400, "VALIDATION_ERROR", "Your password has just changed. Enter the new one", "currentPassword");
            await assertHandleFree(tx, data.handle || null, existing.id);
            if (isAdmin && isSelf && data.role !== undefined && data.role !== "admin") {
                const admins = Number((await tx.query("SELECT count(*)::int AS n FROM public.users WHERE role='admin' AND NOT COALESCE(disabled,false) AND id<>$1", [existing.id])).rows[0].n);
                if (!admins) throw new HttpError(400, "VALIDATION_ERROR", "Keep at least one other active administrator before changing your own role");
            }
            const sets: string[] = ["updated_at=now()"], values: unknown[] = [existing.id];
            const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column}=$${values.length}`); };
            if (data.email !== undefined) set("email", data.email);
            if (data.role !== undefined) set("role", data.role);
            if (data.disabled !== undefined) set("disabled", data.disabled);
            if (data.displayName !== undefined) set("display_name", data.displayName || null);
            if (data.avatar !== undefined) set("avatar", data.avatar || null);
            // Clearing a handle chooses a fresh one: everyone stays reachable by @mention.
            if (data.handle !== undefined) set("handle", data.handle || await chooseHandle(tx, { displayName: data.displayName !== undefined ? data.displayName : existing.display_name, email: data.email ?? existing.email }, { userId: String(existing.id) }));
            if (data.password !== undefined) { const { salt, hash } = await hashPassword(data.password); set("salt", salt); set("hash", hash); }
            if (data.password !== undefined || newEmail) sets.push("reset_password_token=NULL", "reset_password_expiration=NULL");
            await tx.query(`UPDATE public.users SET ${sets.join(",")} WHERE id=$1`, values);
            if (data.sectionScopes !== undefined) await writeSectionScopes(tx, existing.id, data.sectionScopes);
            // A disabled member loses every open session at once, not at the next renewal. A new password ends the
            // others too, because whoever knew the old one may be signed in with it.
            if (data.disabled === true) await revokeAllSessions(tx, existing.id);
            else if (data.password !== undefined) await revokeAllSessions(tx, existing.id, isSelf ? sid : null);
            return publicUser((await tx.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id=$1`, [existing.id])).rows[0]);
        });
    } catch (error) {
        const duplicate = uniqueViolation(error);
        if (duplicate) throw duplicate;
        throw error;
    }
}

/** Delete an account. Keys it sponsored lose their sponsor (and stop authenticating); sessions go with it;
 *  history keeps its `user:<id>` actor strings. Prefer disabling. The last active administrator cannot be removed. */
export async function deleteUser(id: number | string): Promise<SessionUser> {
    if (!/^\d{1,10}$/.test(String(id))) throw new HttpError(404, "NOT_FOUND", "Not Found");
    return transaction(async tx => {
        const existing = (await tx.query(`SELECT ${USER_SELECT} FROM public.users u WHERE u.id::text=$1 FOR UPDATE`, [String(id)])).rows[0];
        if (!existing) throw new HttpError(404, "NOT_FOUND", "Not Found");
        if (existing.role === "admin" && !existing.disabled) {
            const others = Number((await tx.query("SELECT count(*)::int AS n FROM public.users WHERE role='admin' AND NOT COALESCE(disabled,false) AND id<>$1", [existing.id])).rows[0].n);
            if (!others) throw new HttpError(400, "VALIDATION_ERROR", "The last active administrator cannot be deleted");
        }
        await tx.query("DELETE FROM public.users WHERE id=$1", [existing.id]);
        return publicUser(existing);
    });
}

/** Members referenced by other records, shown before a deletion so nobody removes an identity history still cites. */
export async function userReferences(id: number | string): Promise<{ keys: number; tasksAssigned: number; agentsSponsored: number; proposals: number }> {
    const [keys, tasks, agents, proposals] = await Promise.all([
        database().query("SELECT count(*)::int AS n FROM public.api_keys WHERE created_by_id::text=$1", [String(id)]),
        database().query("SELECT count(*)::int AS n FROM pact.tasks WHERE assignee_id=$1", [String(id)]),
        database().query("SELECT count(*)::int AS n FROM pact.agents WHERE sponsor_user_id=$1", [String(id)]),
        database().query("SELECT count(*)::int AS n FROM public.change_proposals WHERE proposed_by_id::text=$1", [String(id)]),
    ]);
    return { keys: keys.rows[0].n, tasksAssigned: tasks.rows[0].n, agentsSponsored: agents.rows[0].n, proposals: proposals.rows[0].n };
}

export const lockStates = (users: SessionUser[]) => attemptState(users.map(user => user.email.toLowerCase()));
