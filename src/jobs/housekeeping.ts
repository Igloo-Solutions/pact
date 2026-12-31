import { purgeExpiredMessages } from "../modules/agent-messages/service";
import { database } from "../modules/db";
/** Ephemeral counters, finished sign-in counts, expired connection leases, and the text of agent messages past their expiry (the message
 *  record stays). Never deletes history or versions. */
export async function housekeeping() {
    const counters = await database().query("DELETE FROM pact.rate_limits WHERE ctid IN (SELECT ctid FROM pact.rate_limits WHERE window_id<$1 ORDER BY window_id LIMIT 1000)", [Math.floor(Date.now() / 60000) - 1440]);
    const attempts = await database().query("DELETE FROM pact.attempts WHERE ends_at<=now()");
    const leases = await database().query("DELETE FROM pact.stream_leases WHERE expires_at<=now()");
    const messages = await purgeExpiredMessages();
    return { counters: counters.rowCount, attempts: attempts.rowCount, leases: leases.rowCount, messages };
}
