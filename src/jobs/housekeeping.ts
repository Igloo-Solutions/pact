import { purgeExpiredMessages } from "../modules/agent-messages/service";
import { database } from "../modules/db";
/** Ephemeral counters, finished sign-in counts, expired connection leases, MCP request telemetry older than 90 days, and the text of agent
 *  messages past their expiry (the message record stays). Never deletes history or versions. */
export async function housekeeping() {
    const counters = await database().query("DELETE FROM pact.rate_limits WHERE ctid IN (SELECT ctid FROM pact.rate_limits WHERE window_id<$1 ORDER BY window_id LIMIT 1000)", [Math.floor(Date.now() / 60000) - 1440]);
    const attempts = await database().query("DELETE FROM pact.attempts WHERE ends_at<=now()");
    const leases = await database().query("DELETE FROM pact.stream_leases WHERE expires_at<=now()");
    const usage = await database().query("DELETE FROM public.mcp_usage_events WHERE id IN (SELECT id FROM public.mcp_usage_events WHERE created_at<now()-interval '90 days' ORDER BY created_at LIMIT 5000)");
    const messages = await purgeExpiredMessages();
    return { counters: counters.rowCount, attempts: attempts.rowCount, leases: leases.rowCount, usage: usage.rowCount, messages };
}
