import { outboxDelay } from "../src/jobs/outbox-delay";
import { syncRepositories } from '../src/modules/integrations/repository-sync';
import { housekeeping } from "../src/jobs/housekeeping";
import { dailyDigest } from "../src/jobs/digest";
import { processGithub } from "../src/modules/integrations/github";
import { database } from "../src/modules/db";
import { processOutbox } from "../src/jobs/outbox";
import { deliverWebhooks } from "../src/jobs/webhooks";
import { deliverEmails } from "../src/jobs/email";
import { runSchedules } from "../src/jobs/recurrence";
import { announceRelease } from "../src/jobs/releases";
import { processInboundEmails } from "../src/modules/inbound-email/intake";
import { reconcileBlockedTasks } from "../src/modules/tasks/unblock";

// In always-on mode notifications run in their own loop below, so the main pass leaves the outbox to it.
const pass = async (outbox = true) => ({releases:await announceRelease(),repositories:await syncRepositories(),housekeeping:await housekeeping(),github:await processGithub(),schedules:await runSchedules(),blockers:await reconcileBlockedTasks(),inboundEmail:await processInboundEmails(),...(outbox ? { outbox: await processOutbox() } : {}),webhooks:await deliverWebhooks(),emails:await deliverEmails(),digest:await dailyDigest()});

/** One bounded pass by default, for an external scheduler. With PACT_WORKER_INTERVAL_SECONDS set, the
 *  worker stays up and runs a pass that often, so notifications and emails go out within the interval.
 *  A failed pass is logged and the next one still runs; SIGTERM finishes the current pass and exits.
 *  Notifications also have their own faster loop (PACT_OUTBOX_INTERVAL_SECONDS, default 5), so assignments and
 *  mentions reach agents quickly even when a slow job such as repository sync holds up the main pass. */
const interval = Number(process.env.PACT_WORKER_INTERVAL_SECONDS ?? 0);
if (!(interval > 0)) {
    try { console.log(JSON.stringify(await pass())); }
    finally { await database().end(); }
} else {
    let stopping = false;
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { stopping = true; });
    const outboxEvery = Math.min(Math.max(Number(process.env.PACT_OUTBOX_INTERVAL_SECONDS ?? 5) || 5, 1), interval);
    const outboxLoop = (async () => {
        let empty = 0;
        while (!stopping) {
            const started = Date.now();
            try {
                const result = await processOutbox();
                empty = result.processed || result.failed ? 0 : empty + 1;
            }
            catch (error) { empty = 0; console.error(JSON.stringify({ at: new Date(started).toISOString(), loop: "outbox", error: error instanceof Error ? error.message : String(error) })); }
            const wait = Math.max(500, outboxDelay(outboxEvery, empty, Number(process.env.PACT_OUTBOX_IDLE_SECONDS)) * 1000 - (Date.now() - started));
            for (let slept = 0; slept < wait && !stopping; slept += 500) await new Promise(resolve => setTimeout(resolve, 500));
        }
    })();
    while (!stopping) {
        const started = Date.now();
        try { console.log(JSON.stringify({ at: new Date(started).toISOString(), ...(await pass(false)) })); }
        catch (error) { console.error(JSON.stringify({ at: new Date(started).toISOString(), error: error instanceof Error ? error.message : String(error) })); }
        const wait = Math.max(1000, interval * 1000 - (Date.now() - started));
        for (let slept = 0; slept < wait && !stopping; slept += 1000) await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await outboxLoop;
    await database().end();
}
