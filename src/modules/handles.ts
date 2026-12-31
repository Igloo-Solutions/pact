import { z } from "zod";
import { database, type Transaction } from "./db";

/** Handles are shared between members, agents and teams so @mentions resolve unambiguously. */
export const handlePattern = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** Accepts the @ people type in front of a handle and any capitalization. The message names the
 *  field because the member form shows it beside the password. */
export const handleSchema = z.string().trim().transform(value => value.replace(/^@/, "").toLowerCase())
    .pipe(z.string().regex(handlePattern, "Handle: use lowercase letters, digits and hyphens, starting and ending with a letter or digit"));

/** True when a member, agent or team other than the excluded one already uses this handle. Usable outside a transaction for account validation. */
export async function handleTaken(handle: string, exclude: { userId?: string; agentId?: string; teamId?: string } = {}, tx?: Transaction | null): Promise<boolean> {
    const client = tx ?? database();
    // A unique index on any one table cannot serialize claims across the three directories.
    if (tx) await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.handle:'||$1,0))", [handle]);
    const users = await client.query("SELECT 1 FROM users WHERE handle=$1 AND ($2::text IS NULL OR id::text<>$2)", [handle, exclude.userId ?? null]);
    if (users.rowCount) return true;
    const agents = await client.query("SELECT 1 FROM pact.agents WHERE handle=$1 AND ($2::uuid IS NULL OR id<>$2)", [handle, exclude.agentId ?? null]);
    if (agents.rowCount) return true;
    return !!(await client.query("SELECT 1 FROM pact.teams WHERE handle=$1 AND ($2::uuid IS NULL OR id<>$2)", [handle, exclude.teamId ?? null])).rowCount;
}

export type ResolvedHandle = { handle: string; kind: "person" | "agent" | "team"; id: string; recipient: string; disabled: boolean };
/** Resolve @handles to notification recipients. Unknown handles are omitted, never guessed. */
export async function resolveHandles(tx: Transaction, handles: string[]): Promise<ResolvedHandle[]> {
    if (!handles.length) return [];
    const people = (await tx.query("SELECT id::text AS id,handle,COALESCE(disabled,false) AS disabled FROM users WHERE handle=ANY($1::text[])", [handles])).rows;
    const agents = (await tx.query("SELECT id,handle,disabled FROM pact.agents WHERE handle=ANY($1::text[])", [handles])).rows;
    const teams = (await tx.query("SELECT id,handle,archived FROM pact.teams WHERE handle=ANY($1::text[])", [handles])).rows;
    return [
        ...teams.map(row => ({ handle: row.handle, kind: "team" as const, id: row.id, recipient: "team:" + row.id, disabled: row.archived })),
        ...people.map(row => ({ handle: row.handle, kind: "person" as const, id: row.id, recipient: row.id, disabled: row.disabled })),
        ...agents.map(row => ({ handle: row.handle, kind: "agent" as const, id: row.id, recipient: `agent:${row.id}`, disabled: row.disabled })),
    ];
}

/** Keep named handles on the comment, and snapshot the audience of newly named teams on the event. */
export async function mentionAudience(tx: Transaction, named: string[], comment?: { id: string; task_id: string; mentions: string[] }, told = new Set<string>()) {
    const previous = comment?.mentions ?? [];
    const added = named.filter(ref => !previous.includes(ref) && !told.has(ref));
    const mentions = added.filter(ref => !ref.startsWith("team:"));
    const ids = added.filter(ref => ref.startsWith("team:")).map(ref => ref.slice(5));
    if (!ids.length) return { mentions };
    // When a second team overlaps the first, use the original audience even if its roster changed.
    const seen = new Set([...named, ...previous, ...told]);
    const priorTeams = previous.filter(ref => ref.startsWith("team:")).map(ref => ref.slice(5));
    if (comment && priorTeams.length) {
        const snapshots = await tx.query(`SELECT DISTINCT ON (team->>'teamId') team->'recipients' AS recipients
            FROM pact.events e CROSS JOIN LATERAL jsonb_array_elements(e.data->'teamMentions') team
            WHERE e.task_id=$1 AND e.operation='tasks.comment' AND e.data->'after'->>'id'=$2
                AND team->>'teamId'=ANY($3::text[]) ORDER BY team->>'teamId',e.seq DESC`, [comment.task_id, comment.id, priorTeams]);
        for (const row of snapshots.rows) for (const recipient of row.recipients) seen.add(recipient);
    }
    const members = await tx.query(`SELECT m.team_id,COALESCE(u.id::text,'agent:'||a.id) AS recipient
        FROM pact.team_members m LEFT JOIN users u ON u.id::text=m.member_id AND NOT COALESCE(u.disabled,false)
        LEFT JOIN pact.agents a ON a.id::text=m.member_id AND NOT a.disabled
        WHERE m.team_id=ANY($1::uuid[]) AND (u.id IS NOT NULL OR a.id IS NOT NULL)`, [ids]);
    const teamMentions = ids.map(teamId => ({ teamId, recipients: members.rows.filter(row => row.team_id === teamId)
        .map(row => row.recipient as string).filter(ref => !seen.has(ref)) }));
    return { mentions, teamMentions };
}

/** Lowercase letters, digits and single hyphens, trimmed to fit a handle. */
export function slugHandle(value: string): string {
    return value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
}

/** Everyone has a handle so they can be @mentioned. When none is given, choose one the way people
 *  already name each other here: the first name, then the start of the email address, then the whole
 *  name, adding -2, -3 … when those are taken by a member or an agent. Migration 0030 applies the same
 *  rule to members who had none. */
export async function chooseHandle(client: Transaction, person: { displayName?: string | null; email: string }, exclude: { userId?: string } = {}): Promise<string> {
    const local = person.email.split("@")[0] ?? "";
    const candidates = [person.displayName?.trim().split(/\s+/)[0] ?? "", local.split(/[._+-]/)[0] ?? "", person.displayName ?? "", local]
        .map(slugHandle).filter(candidate => handlePattern.test(candidate));
    const base = candidates[0] ?? "member";
    for (const candidate of [...new Set(candidates)]) if (!(await handleTaken(candidate, exclude, client))) return candidate;
    for (let n = 2; ; n++) {
        const candidate = `${base.slice(0, 40 - String(n).length - 1)}-${n}`;
        if (!(await handleTaken(candidate, exclude, client))) return candidate;
    }
}
