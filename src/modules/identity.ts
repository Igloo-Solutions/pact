import type { Principal } from "../lib/security";
import type { WikiScope } from "../lib/auth-types";
import { DomainError, fail, type Transaction } from "./db";
export type Actor = Principal & { serviceId?:string };
/** Stable audit identity. Agent keys resolve to their durable agent identity so key rotation keeps authorship and receipts. */
export const actorId = (actor: Actor) => actor.serviceId ? `service:${actor.serviceId}` : actor.agentId ? `agent:${actor.agentId}` : actor.keyId ? `key:${actor.keyId}:${actor.userId}` : `user:${actor.userId}`;
/** Inbox/subscription identity: agents own their inbox; plain keys share their sponsor's. */
export const recipientId = (actor: Actor) => actor.agentId ? `agent:${actor.agentId}` : String(actor.userId);
export const isAgentReference = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
/** Recipient for an assignee value: agent IDs are UUIDs, member IDs are integers. */
export const assigneeRecipient = (assigneeId: string) => isAgentReference(assigneeId) ? `agent:${assigneeId}` : assigneeId;
/** Recipient that an audit actor string maps to, used to avoid self-notification. */
export function actorRecipient(actor: string): string | null {
    if (actor.startsWith("agent:")) return actor;
    if (actor.startsWith("user:")) return actor.slice(5);
    if (actor.startsWith("key:")) return actor.slice(actor.lastIndexOf(":") + 1);
    return null;
}

/** Administrator work is browser-only unless the operation names a grant: a key passes the admin gate only where its
 *  administrator deliberately added that grant to the key. A sponsor's delegated vote uses a separate
 *  wiki:approve grant and named-reviewer checks in the context service. */
export async function authorize(tx: Pick<Transaction, "query">, actor: Actor | null, write = false, boardId?: string, admin = false, area = "tasks", adminGrant?: WikiScope) {
    if (!actor?.userId) fail("UNAUTHENTICATED", "Sign in to continue");
    const user = (await tx.query("SELECT id,role,disabled FROM users WHERE id::text=$1", [actor.userId])).rows[0];
    if (!user || user.disabled) fail("UNAUTHENTICATED", "Account unavailable");
    if (admin && user.role !== "admin") fail("FORBIDDEN", "Administrator session required");
    if (admin && actor.keyId && !adminGrant) fail("FORBIDDEN", "Administrator session required");
    if (write && !["admin","editor","contributor"].includes(user.role)) fail("FORBIDDEN", "Editor role required");
    if (actor.keyId) {
        const key = (await tx.query("SELECT id,created_by_id,expires_at,revoked_at,board_ids,all_boards,agent_id FROM api_keys WHERE key_id=$1",[actor.keyId])).rows[0];
        if (!key || key.revoked_at || (key.expires_at && new Date(key.expires_at) <= new Date()) || String(key.created_by_id) !== actor.userId) fail("UNAUTHENTICATED", "Credential unavailable");
        if ((key.agent_id ?? undefined) !== actor.agentId) fail("UNAUTHENTICATED", "Credential unavailable");
        if (actor.agentId) {
            const agent = (await tx.query("SELECT disabled FROM pact.agents WHERE id=$1", [actor.agentId])).rows[0];
            if (!agent || agent.disabled) fail("UNAUTHENTICATED", "Agent unavailable");
        }
        const scope = `${area}:${write ? "write" : "read"}`;
        const grant = (await tx.query("SELECT value FROM api_keys_scopes WHERE parent_id=$1 AND value=$2", [key.id,scope])).rows[0];
        if (!grant) fail("FORBIDDEN", "Task scope required");
        if (admin && adminGrant) {
            const elevated = (await tx.query("SELECT value FROM api_keys_scopes WHERE parent_id=$1 AND value=$2", [key.id,adminGrant])).rows[0];
            if (!elevated) fail("FORBIDDEN", `This credential needs the ${adminGrant} grant`);
        }
        if (boardId && !key.all_boards && !(key.board_ids ?? []).includes(boardId)) fail("NOT_FOUND", "Board not found");
    }
    return user;
}
/** Whether the caller may name who decides a change: an administrator's browser session, or a key carrying the
 *  wiki:decide grant whose sponsor is an administrator now. This is the live check context.triage applies. */
export async function mayNameDeciders(tx: Transaction, actor: Actor) {
    try {
        await authorize(tx, actor, true, undefined, true, "wiki", "wiki:decide");
        return true;
    } catch (error) {
        if (error instanceof DomainError && error.code === "FORBIDDEN") return false;
        throw error;
    }
}
/** The boards a key reaches, read from the database on every call rather than from a cached principal. A key
 *  granted every board also reaches boards created after it. */
export async function keyBoardIds(tx: Pick<Transaction, "query">, keyId: string): Promise<string[]> {
    const row = (await tx.query(`SELECT CASE WHEN k.all_boards THEN COALESCE((SELECT jsonb_agg(b.id::text) FROM pact.boards b), '[]'::jsonb)
        ELSE COALESCE(k.board_ids, '[]'::jsonb) END AS board_ids FROM api_keys k WHERE k.key_id=$1`, [keyId])).rows[0];
    return (row?.board_ids ?? []) as string[];
}
export async function activeUser(tx: Transaction, userId: string) {
    if (!(await tx.query("SELECT 1 FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)",[userId])).rowCount) fail("VALIDATION_ERROR", "Select an active member");
}
/** Assignees may be active members or active agents. */
export async function activeAssignee(tx: Transaction, assigneeId: string) {
    if (isAgentReference(assigneeId)) {
        if (!(await tx.query("SELECT 1 FROM pact.agents WHERE id=$1 AND NOT disabled",[assigneeId])).rowCount) fail("VALIDATION_ERROR", "Select an active member or agent");
        return;
    }
    await activeUser(tx, assigneeId);
}
