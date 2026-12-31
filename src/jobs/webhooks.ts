import { createHmac, timingSafeEqual } from "node:crypto";
import { transaction, database } from "../modules/db";
import { postWebhook, type WebhookTransport } from "./webhook-transport";
import { agentReadsBoard, agentReadsDocuments, KNOWLEDGE_ONLY, projectLegacyTitles } from "../modules/agent-access";
import { redactTaskContext } from "../modules/visibility";

export const maxAttempts = 6;
export function signWebhook(secret: string, timestamp: number, body: string) {
    return `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}
/** Receiver-side check for agents that expose an endpoint. Rejects stale timestamps and malformed headers. */
export function verifyWebhookSignature(secret: string, header: string | null, body: string, now = Date.now(), toleranceMs = 5 * 60 * 1000): boolean {
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
    if (!match) return false;
    const timestamp = Number(match[1]);
    if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > toleranceMs) return false;
    const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"));
    const supplied = Buffer.from(match[2]);
    return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

type Delivery = { id: string; agent_id: string; event_id: string; payload: Record<string, unknown>; created_at: Date; attempts: number; webhook_url: string | null; webhook_secret: string | null; disabled: boolean };
/** Deliver pending agent webhooks. Claims a bounded batch, posts outside the claim transaction, and records outcomes with exponential backoff. */
export async function deliverWebhooks(limit = 50, fetchImpl: WebhookTransport = postWebhook) {
    if (process.env.PACT_JOBS_ENABLED !== "true") return { disabled: true };
    if (process.env.PACT_EXTERNAL_EFFECTS_ENABLED !== "true") return { disabled: true, reason: "external effects disabled" };
    const claimed: Delivery[] = await transaction(async tx => {
        // available_at doubles as the lease deadline while sending. Attempts fence late workers.
        await tx.query("UPDATE pact.webhook_deliveries SET state='failed',last_error='Delivery lease expired after final attempt' WHERE state='sending' AND available_at<=now() AND attempts >= $1", [maxAttempts]);
        const rows: Delivery[] = (await tx.query(
            `SELECT d.id,d.agent_id,d.event_id,d.payload,d.created_at,d.attempts,a.webhook_url,a.webhook_secret,a.disabled FROM pact.webhook_deliveries d JOIN pact.agents a ON a.id=d.agent_id
             WHERE d.state IN ('pending','sending') AND d.available_at<=now() AND d.attempts<$2 ORDER BY d.available_at,d.id LIMIT $1 FOR UPDATE OF d SKIP LOCKED`, [Math.max(1, Math.min(50, Math.floor(limit) || 50)), maxAttempts])).rows;
        // At most 50 sequential ten-second sends fit within this ten-minute lease.
        if (rows.length) await tx.query("UPDATE pact.webhook_deliveries SET state='sending',attempts=attempts+1,available_at=now()+interval '10 minutes' WHERE id=ANY($1::uuid[])", [rows.map(r => r.id)]);
        for (const row of rows) row.attempts++;
        return rows;
    });
    let delivered = 0, failed = 0, skipped = 0;
    for (const delivery of claimed) {
        if (delivery.disabled || !delivery.webhook_url || !delivery.webhook_secret) {
            const result=await database().query("UPDATE pact.webhook_deliveries SET state='skipped',last_error='Agent disabled or webhook not configured' WHERE id=$1 AND state='sending' AND attempts=$2", [delivery.id,delivery.attempts]); skipped+=result.rowCount??0; continue;
        }
        // Checked again at send time: a delivery queued before the agent lost documentation access, or before this check
        // existed, still leaves PACT only with what the agent may read now. Knowledge-only events are not sent at all.
        // A failed access check fails closed for this delivery alone: it is retried later, and the batch carries on.
        let reads: boolean;
        try {
            const { taskId, boardId } = delivery.payload;
            if (taskId && (typeof boardId !== "string" || !await agentReadsBoard(database(), delivery.agent_id, boardId))) {
                const result = await database().query("UPDATE pact.webhook_deliveries SET state='skipped',last_error='Board access unavailable' WHERE id=$1 AND state='sending' AND attempts=$2", [delivery.id, delivery.attempts]);
                skipped += result.rowCount ?? 0;
                continue;
            }
            reads = await agentReadsDocuments(database(), delivery.agent_id);
        }
        catch {
            const result = await database().query("UPDATE pact.webhook_deliveries SET state=$2,last_error='Access check unavailable',available_at=now()+($4||' minutes')::interval WHERE id=$1 AND state='sending' AND attempts=$3", [delivery.id, delivery.attempts >= maxAttempts ? "failed" : "pending", delivery.attempts, String(2 ** delivery.attempts)]);
            failed += result.rowCount ?? 0; continue;
        }
        if (!reads && KNOWLEDGE_ONLY.has(String(delivery.payload.operation))) {
            const result=await database().query("UPDATE pact.webhook_deliveries SET state='skipped',last_error='Agent can no longer read documents' WHERE id=$1 AND state='sending' AND attempts=$2", [delivery.id,delivery.attempts]); skipped+=result.rowCount??0; continue;
        }
        // A payload queued before an upgrade can carry text the old decision forms wrote; it is projected like any other
        // restricted read before it leaves PACT. If that cannot be done now, this delivery alone is retried later.
        let payload: Record<string, unknown>;
        try { payload = reads ? delivery.payload : await projectLegacyTitles(database(), redactTaskContext(delivery.payload), delivery.created_at) as Record<string, unknown>; }
        catch {
            const result = await database().query("UPDATE pact.webhook_deliveries SET state=$2,last_error='Projection unavailable',available_at=now()+($4||' minutes')::interval WHERE id=$1 AND state='sending' AND attempts=$3", [delivery.id, delivery.attempts >= maxAttempts ? "failed" : "pending", delivery.attempts, String(2 ** delivery.attempts)]);
            failed += result.rowCount ?? 0; continue;
        }
        const body = JSON.stringify({ ...payload, deliveryId: delivery.id, attempt: delivery.attempts });
        const timestamp = Date.now();
        let error: string | null = null;
        try {
            const response = await fetchImpl(delivery.webhook_url, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "PACT-Webhooks/1", "X-PACT-Delivery": delivery.id, "X-PACT-Event": String(delivery.payload.operation ?? ""), "X-PACT-Signature": signWebhook(delivery.webhook_secret, timestamp, body) }, body, redirect: "manual", signal: AbortSignal.timeout(10000) });
            if (!response.ok) error = `HTTP ${response.status}`;
        } catch { error = "Webhook destination unavailable or blocked"; }
        if (!error) { const result=await database().query("UPDATE pact.webhook_deliveries SET state='delivered',delivered_at=now(),last_error=NULL WHERE id=$1 AND state='sending' AND attempts=$2", [delivery.id,delivery.attempts]); delivered+=result.rowCount??0; continue; }
        const attempts = delivery.attempts;
        const exhausted = attempts >= maxAttempts;
        const result=await database().query("UPDATE pact.webhook_deliveries SET state=$2,last_error=$4,available_at=now()+($5||' minutes')::interval WHERE id=$1 AND state='sending' AND attempts=$3", [delivery.id, exhausted ? "failed" : "pending", attempts, error, String(2 ** attempts)]);
        failed+=result.rowCount??0;
    }
    return { claimed: claimed.length, delivered, failed, skipped };
}
