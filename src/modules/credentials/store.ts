import type { SectionScope, UpdateApiKey, WikiScope } from "@/lib/auth-types";
import { database, transaction, fail, id, type Transaction } from "../db";
import type { Actor } from "../identity";
import { loadUserById } from "../accounts/sessions";
import { sessionPrincipalFromRole } from "@/lib/security";

/** Agent credential storage on the existing `api_keys`, `api_keys_scopes` and `api_keys_section_scopes`
 *  tables, and MCP usage telemetry on `mcp_usage_events`. Key IDs, secret hashes, the pepper, expiry,
 *  revocation, sponsors, scopes, section grants, board allowlists and agent links are stored exactly as
 *  before, so every key issued earlier keeps working and the transactional authorization checks in
 *  identity.ts and the context services keep reading the same rows. */
export type StoredKey = {
    id: number; keyId: string; name: string; secretHash: string; boardIds: string[]; allBoards: boolean; agentId: string | null;
    scopes: WikiScope[]; sectionScopes: SectionScope[]; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null;
    createdBy: number | null; createdAt: string; updatedAt: string;
};
type Queryable = Pick<Transaction, "query">;
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value == null ? null : String(value);
const KEY_SELECT = `k.id,k.key_id,k.name,k.secret_hash,k.board_ids,k.all_boards,k.agent_id,k.expires_at,k.revoked_at,k.last_used_at,k.created_by_id,k.created_at,k.updated_at,
    COALESCE((SELECT array_agg(s.value::text ORDER BY s."order") FROM public.api_keys_scopes s WHERE s.parent_id=k.id AND s.value IS NOT NULL),'{}') AS scopes,
    COALESCE((SELECT array_agg(s.value::text ORDER BY s."order") FROM public.api_keys_section_scopes s WHERE s.parent_id=k.id AND s.value IS NOT NULL),'{}') AS section_scopes`;

function storedKey(row: Record<string, unknown>): StoredKey {
    return {
        id: Number(row.id), keyId: String(row.key_id), name: String(row.name), secretHash: String(row.secret_hash),
        boardIds: Array.isArray(row.board_ids) ? (row.board_ids as string[]) : [], allBoards: row.all_boards === true, agentId: (row.agent_id as string | null) ?? null,
        scopes: (row.scopes as WikiScope[]) ?? [], sectionScopes: (row.section_scopes as SectionScope[]) ?? [],
        expiresAt: iso(row.expires_at), revokedAt: iso(row.revoked_at), lastUsedAt: iso(row.last_used_at),
        createdBy: row.created_by_id == null ? null : Number(row.created_by_id), createdAt: iso(row.created_at) ?? "", updatedAt: iso(row.updated_at) ?? "",
    };
}

/** The key a bearer token names, if it has not been revoked. Expiry and sponsor checks stay with the caller. */
export async function findActiveKey(keyId: string, client: Queryable = database()): Promise<StoredKey | null> {
    const row = (await client.query(`SELECT ${KEY_SELECT} FROM public.api_keys k WHERE k.key_id=$1 AND k.revoked_at IS NULL LIMIT 1`, [keyId])).rows[0];
    return row ? storedKey(row) : null;
}

export async function listKeys(limit = 100, client: Queryable = database()): Promise<StoredKey[]> {
    return (await client.query(`SELECT ${KEY_SELECT} FROM public.api_keys k ORDER BY k.created_at DESC,k.id DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 1000)])).rows.map(storedKey);
}

export async function createKey(input: { name: string; keyId: string; secretHash: string; boardIds: string[]; allBoards: boolean; agentId: string | null; scopes: readonly WikiScope[]; sectionScopes: readonly SectionScope[]; expiresAt: string | null; createdBy: number; approvalDelegatedBy?: string }): Promise<StoredKey> {
    return transaction(async tx => {
        if (input.scopes.includes("wiki:approve")) {
            if (input.approvalDelegatedBy !== String(input.createdBy)) fail("FORBIDDEN", "Only the sponsor can delegate their decision approval");
            if (!input.scopes.includes("wiki:read") || !input.sectionScopes.includes("documentation")) fail("VALIDATION_ERROR", "Decision approval needs wiki:read and documentation access");
        }
        const row = (await tx.query("INSERT INTO public.api_keys(name,key_id,secret_hash,board_ids,all_boards,agent_id,expires_at,created_by_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
            [input.name, input.keyId, input.secretHash, JSON.stringify(input.allBoards ? [] : input.boardIds), input.allBoards, input.agentId, input.expiresAt, input.createdBy])).rows[0];
        for (const [index, value] of input.scopes.entries()) await tx.query('INSERT INTO public.api_keys_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, row.id, value]);
        for (const [index, value] of input.sectionScopes.entries()) await tx.query('INSERT INTO public.api_keys_section_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, row.id, value]);
        if (input.scopes.includes("wiki:approve")) await approvalAccessEvent(tx, input.approvalDelegatedBy!, input.keyId, true);
        return storedKey((await tx.query(`SELECT ${KEY_SELECT} FROM public.api_keys k WHERE k.id=$1`, [row.id])).rows[0]);
    });
}

async function approvalAccessEvent(tx: Transaction, userId: string, keyId: string, enabled: boolean) {
    await tx.query("INSERT INTO pact.context_activity(id,actor,operation,data) VALUES($1,$2,'credentials.approval_access',$3)", [id(), `user:${userId}`, JSON.stringify({ keyId, enabled })]);
}

/** A sponsor explicitly delegates their own vote. Administrators can remove another
 * member's delegation, but cannot give consent for that member. No key rotation. */
export async function updateKeyApproval(keyId: number, enabled: boolean, actor: Actor): Promise<StoredKey | null> {
    return transaction(async tx => {
        if (!actor.userId || actor.keyId || actor.agentId || actor.serviceId) fail("FORBIDDEN", "Only a member can manage approval delegation");
        const user = await loadUserById(tx, actor.userId);
        if (!user || user.disabled) fail("UNAUTHENTICATED", "Account unavailable");
        const row = (await tx.query("SELECT id,key_id,created_by_id,expires_at FROM api_keys WHERE id=$1 AND revoked_at IS NULL FOR UPDATE", [keyId])).rows[0];
        if (!row) return null;
        const own = String(row.created_by_id) === actor.userId;
        if (enabled ? !own : !own && user.role !== "admin") fail("FORBIDDEN", "Only the sponsor can enable approval; the sponsor or an administrator can disable it");
        if (enabled) {
            if (!sessionPrincipalFromRole(user).sectionScopes.includes("documentation")) fail("FORBIDDEN", "The sponsor needs current documentation access to delegate a decision");
            if (row.expires_at && new Date(row.expires_at) <= new Date()) fail("VALIDATION_ERROR", "Renew the expired credential before enabling approval");
            const key = await findActiveKey(row.key_id, tx);
            if (!key?.scopes.includes("wiki:read") || !key.sectionScopes.includes("documentation")) fail("VALIDATION_ERROR", "Decision approval needs wiki:read and documentation access");
            if (!key.scopes.includes("wiki:approve")) await tx.query('INSERT INTO api_keys_scopes("order",parent_id,value) SELECT COALESCE(max("order"),0)+1,$1,\'wiki:approve\' FROM api_keys_scopes WHERE parent_id=$1', [keyId]);
        } else await tx.query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='wiki:approve'", [keyId]);
        await tx.query("UPDATE api_keys SET updated_at=now() WHERE id=$1", [keyId]);
        await approvalAccessEvent(tx, actor.userId, row.key_id, enabled);
        return findActiveKey(row.key_id, tx);
    });
}

/** Change a live key without reissuing it. The sponsor or an administrator may do this, and the result can never
 *  exceed the sponsor's current rights: the same rules as creating the key. Only board IDs that exist are kept. */
export async function updateKey(keyId: number, input: UpdateApiKey, actor: Actor): Promise<StoredKey | null> {
    return transaction(async tx => {
        if (!actor.userId || actor.keyId || actor.agentId || actor.serviceId) fail("FORBIDDEN", "Only a member can change a key");
        const user = await loadUserById(tx, actor.userId);
        if (!user || user.disabled) fail("UNAUTHENTICATED", "Account unavailable");
        const row = (await tx.query("SELECT key_id,created_by_id FROM public.api_keys WHERE id=$1 AND revoked_at IS NULL FOR UPDATE", [keyId])).rows[0];
        if (!row) return null;
        const own = String(row.created_by_id) === actor.userId;
        if (!own && user.role !== "admin") fail("FORBIDDEN", "Only the key's sponsor or an administrator can change it");
        const current = (await findActiveKey(row.key_id, tx))!;
        if (input.expiresAt && new Date(input.expiresAt) <= new Date()) fail("VALIDATION_ERROR", "Expiry must be in the future");

        if (input.scopes || input.sectionScopes) {
            const sponsor = own ? user : row.created_by_id == null ? null : await loadUserById(tx, String(row.created_by_id));
            if (!sponsor || sponsor.disabled) fail("VALIDATION_ERROR", "Sponsor must be active");
            const authority = sessionPrincipalFromRole(sponsor);
            const scopes = [...new Set(input.scopes ?? current.scopes)].filter(scope => scope !== "keys:manage" && authority.scopes.includes(scope));
            const sections = [...new Set(input.sectionScopes ?? current.sectionScopes)].filter(scope => authority.sectionScopes.includes(scope));
            if (!scopes.length) fail("VALIDATION_ERROR", "Leave the key at least one permission its sponsor has");
            const had = current.scopes.includes("wiki:approve"), has = scopes.includes("wiki:approve");
            if (has && !had && !own) fail("FORBIDDEN", "Only the sponsor can delegate their decision approval");
            if (has && (!scopes.includes("wiki:read") || !sections.includes("documentation"))) fail("VALIDATION_ERROR", "Decision approval needs wiki:read and documentation access");
            if (input.scopes) {
                await tx.query("DELETE FROM public.api_keys_scopes WHERE parent_id=$1", [keyId]);
                for (const [index, value] of scopes.entries()) await tx.query('INSERT INTO public.api_keys_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, keyId, value]);
            }
            if (input.sectionScopes) {
                await tx.query("DELETE FROM public.api_keys_section_scopes WHERE parent_id=$1", [keyId]);
                for (const [index, value] of sections.entries()) await tx.query('INSERT INTO public.api_keys_section_scopes("order",parent_id,value) VALUES($1,$2,$3)', [index + 1, keyId, value]);
            }
            if (had !== has) await approvalAccessEvent(tx, actor.userId, row.key_id, has);
        }
        const boards = input.allBoards === undefined ? null : input.allBoards || !input.boardIds?.length ? []
            : (await tx.query("SELECT id::text FROM pact.boards WHERE id=ANY($1::uuid[]) ORDER BY name,id", [input.boardIds])).rows.map(board => board.id as string);
        await tx.query(`UPDATE public.api_keys SET name=COALESCE($2,name),
            expires_at=CASE WHEN $3 THEN NULL ELSE COALESCE($4::timestamptz,expires_at) END,
            board_ids=COALESCE($5::jsonb,board_ids),all_boards=COALESCE($6,all_boards),updated_at=now() WHERE id=$1`,
            [keyId, input.name ?? null, input.neverExpires === true, input.expiresAt ?? null, boards && JSON.stringify(boards), input.allBoards ?? null]);
        return findActiveKey(row.key_id, tx);
    });
}

/** Last-used telemetry touches one column so concurrent authentication never rewrites grant rows. */
export async function touchKey(id: number): Promise<void> {
    await database().query("UPDATE public.api_keys SET last_used_at = now() WHERE id = $1", [id]);
}

export type ClientInfo = {
    clientName?: string; clientVersion?: string; requestedProtocol?: string;
    capabilities?: string[]; userAgent?: string; protocolVersion?: string;
};
export type ConnectingApp = { name: string; version: string | null; protocol: string | null; ui: boolean; lastSeen: string };
export type UsageEvent = ClientInfo & { id: string; keyId: string; toolName: string | null; rpcMethod: string; outcome: "success" | "error"; statusCode: number; durationMs: number; createdAt: string };

export async function recordUsageEvent(event: ClientInfo & { keyId: string; toolName?: string; rpcMethod: string; outcome: "success" | "error"; statusCode: number; durationMs: number }): Promise<void> {
    await database().query("INSERT INTO public.mcp_usage_events(key_id,tool_name,rpc_method,outcome,status_code,duration_ms,client_name,client_version,requested_protocol,capabilities,user_agent,protocol_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        [event.keyId, event.toolName ?? null, event.rpcMethod, event.outcome, event.statusCode, event.durationMs,
            event.clientName, event.clientVersion, event.requestedProtocol, event.capabilities, event.userAgent, event.protocolVersion]);
}

export async function usageReport(limit = 100): Promise<{ summary: { total: number; last24Hours: number; errorsLast24Hours: number }; apps: ConnectingApp[]; events: UsageEvent[] }> {
    const [summary, events, apps] = await Promise.all([
        database().query("SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at>=now()-interval '24 hours')::int AS last24, count(*) FILTER (WHERE created_at>=now()-interval '24 hours' AND outcome='error')::int AS errors24 FROM public.mcp_usage_events"),
        database().query("SELECT id,key_id,tool_name,rpc_method,outcome::text AS outcome,status_code,duration_ms,created_at,client_name,client_version,requested_protocol,capabilities,user_agent,protocol_version FROM public.mcp_usage_events ORDER BY created_at DESC,id DESC LIMIT $1", [Math.min(Math.max(limit, 1), 1000)]),
        database().query(`SELECT client_name,client_version,requested_protocol,COALESCE('ui'=ANY(capabilities),false) AS ui,max(created_at) AS last_seen
            FROM public.mcp_usage_events WHERE client_name IS NOT NULL AND client_name<>''
            GROUP BY 1,2,3,4 ORDER BY last_seen DESC LIMIT 20`),
    ]);
    return {
        summary: { total: summary.rows[0].total, last24Hours: summary.rows[0].last24, errorsLast24Hours: summary.rows[0].errors24 },
        apps: apps.rows.map(row => ({ name: row.client_name, version: row.client_version, protocol: row.requested_protocol, ui: row.ui, lastSeen: iso(row.last_seen) ?? "" })),
        events: events.rows.map(row => ({ id: String(row.id), keyId: row.key_id, toolName: row.tool_name ?? null, rpcMethod: row.rpc_method, outcome: row.outcome, statusCode: Number(row.status_code), durationMs: Number(row.duration_ms),
            clientName: row.client_name ?? undefined, clientVersion: row.client_version ?? undefined, requestedProtocol: row.requested_protocol ?? undefined,
            capabilities: row.capabilities ?? undefined, userAgent: row.user_agent ?? undefined, protocolVersion: row.protocol_version ?? undefined, createdAt: iso(row.created_at) ?? "" })),
    };
}
