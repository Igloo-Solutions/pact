import { randomBytes } from "node:crypto";
import { z } from "zod";
import { type Transaction, transaction, id, receipt, fail } from "./db";
import { authorize, actorId, activeUser, type Actor } from "./identity";
import { handleSchema, handleTaken, slugHandle } from "./handles";
import { event } from "./tasks/service";
import { webhookDestination } from "../jobs/webhook-transport";
export { handlePattern, handleSchema, handleTaken, resolveHandles } from "./handles";

const webhookUrl = z.string().url().max(2000).refine(value => {
    try { webhookDestination(value); return true; } catch { return false; }
}, "Use an allowed HTTPS webhook origin; private addresses require operator configuration");

export type Agent = { id: string; handle: string; name: string; description: string; sponsor_user_id: string; webhook_url: string | null; disabled: boolean; version: number; created_by: string; created_at: string; updated_at: string; webhook_configured: boolean };
const publicColumns = "id,handle,name,description,sponsor_user_id,webhook_url,disabled,version,created_by,created_at,updated_at,(webhook_secret IS NOT NULL) AS webhook_configured";

/** A webhook address often carries its own secret, so only those who can use it see it. Everyone still sees that there
 *  is one. `role` is the caller's, as `authorize` returned it. */
export async function readAgents(tx: Pick<Transaction, "query">, actor: Actor, role: string, includeDisabled: boolean) {
    const rows = (await tx.query<Agent>(`SELECT ${publicColumns} FROM pact.agents WHERE $1 OR NOT disabled ORDER BY handle`, [includeDisabled])).rows;
    return rows.map(agent => role === "admin" || agent.sponsor_user_id === actor.userId ? agent : { ...agent, webhook_url: null });
}
export const listAgentsInput = z.object({ includeDisabled: z.boolean().default(false) }).strict();
export async function listAgents(actor: Actor, input: unknown) {
    const args = listAgentsInput.parse(input ?? {});
    return transaction(async tx => {
        const user = await authorize(tx, actor);
        return readAgents(tx, actor, user.role, args.includeDisabled);
    });
}

/** The member's agent identity for a new key: the oldest active identity they are responsible for, or a
 *  new one named after them (`@<handle>-agent`) when they have none, so every member can connect an agent
 *  without asking an administrator. The sponsor lock keeps two concurrent keys from creating two identities. */
export async function ensureMemberAgent(actor: Actor, member: { id: number | string; email: string; displayName?: string | null; handle?: string | null }): Promise<{ id: string; handle: string }> {
    return transaction(async tx => {
        await activeUser(tx, String(member.id));
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.agents:sponsor:'||$1,0))", [String(member.id)]);
        const existing = (await tx.query("SELECT id,handle FROM pact.agents WHERE sponsor_user_id=$1 AND NOT disabled ORDER BY created_at,handle LIMIT 1", [String(member.id)])).rows[0];
        if (existing) return existing;
        const base = slugHandle(`${member.handle || member.email.split("@")[0] || "member"}`).slice(0, 34).replace(/-+$/g, "") || "member";
        let handle = `${base}-agent`;
        for (let n = 2; await handleTaken(handle, {}, tx); n++) handle = `${base}-agent-${n}`;
        const name = `${member.displayName?.trim() || member.email}'s agent`.slice(0, 100);
        const result: Agent = (await tx.query(`INSERT INTO pact.agents(id,handle,name,description,sponsor_user_id,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${publicColumns}`,
            [id(), handle, name, "Created automatically for this member's first agent key.", String(member.id), actorId(actor)])).rows[0];
        await event(tx, actor, null, null, "agents.save", { before: null, after: result });
        return { id: result.id, handle: result.handle };
    });
}

export const saveAgentInput = z.object({
        agentId: z.string().uuid().optional(), expectedVersion: z.number().int().positive().optional(),
        handle: handleSchema, name: z.string().trim().min(1).max(100), description: z.string().max(2000).default(""),
        sponsorUserId: z.string().regex(/^\d+$/), webhookUrl: webhookUrl.nullable().optional(), rotateWebhookSecret: z.boolean().default(false),
        disabled: z.boolean().default(false), idempotencyKey: z.string(),
    }).strict();
export async function saveAgent(actor: Actor, input: unknown) {
    const args = saveAgentInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor, true, undefined, true);
        await activeUser(tx, args.sponsorUserId);
        return receipt(tx, actorId(actor), "agents.save", args.idempotencyKey, args, async () => {
            if (await handleTaken(args.handle, { agentId: args.agentId }, tx)) fail("VALIDATION_ERROR", "This handle is already used by a member, agent or team");
            let previous: (Agent & { webhook_secret: string | null }) | undefined;
            if (args.agentId) {
                previous = (await tx.query("SELECT * FROM pact.agents WHERE id=$1 FOR UPDATE", [args.agentId])).rows[0];
                if (!previous) fail("NOT_FOUND", "Agent not found");
                if (previous.version !== args.expectedVersion) fail("VERSION_CONFLICT", "Agent changed; reload before saving", { current: { ...previous, webhook_secret: undefined } });
            }
            const wantsWebhook = !!args.webhookUrl;
            let webhookSecret: string | null = wantsWebhook ? previous?.webhook_secret ?? null : null;
            let issuedSecret: string | undefined;
            if (wantsWebhook && (!webhookSecret || args.rotateWebhookSecret)) { webhookSecret = randomBytes(32).toString("base64url"); issuedSecret = webhookSecret; }
            let result: Agent;
            if (previous) {
                result = (await tx.query(`UPDATE pact.agents SET handle=$1,name=$2,description=$3,sponsor_user_id=$4,webhook_url=$5,webhook_secret=$6,disabled=$7,version=version+1,updated_at=now() WHERE id=$8 RETURNING ${publicColumns}`,
                    [args.handle, args.name, args.description, args.sponsorUserId, args.webhookUrl ?? null, webhookSecret, args.disabled, previous.id])).rows[0];
            } else {
                result = (await tx.query(`INSERT INTO pact.agents(id,handle,name,description,sponsor_user_id,webhook_url,webhook_secret,disabled,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${publicColumns}`,
                    [id(), args.handle, args.name, args.description, args.sponsorUserId, args.webhookUrl ?? null, webhookSecret, args.disabled, actorId(actor)])).rows[0];
            }
            await event(tx, actor, null, null, "agents.save", { before: previous ? { ...previous, webhook_secret: undefined } : null, after: result });
            return { ...result, webhookSecret: issuedSecret };
        });
    });
}
