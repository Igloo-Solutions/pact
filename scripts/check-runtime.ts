import { database } from "../src/modules/db";
// Scheduler/monitor entry point: emits counts only and exits nonzero when attention is needed.
try {
    const pool=database();
    const status=(await pool.query(`SELECT
        (SELECT count(*)::int FROM pact.webhook_deliveries WHERE state='failed') AS failed_deliveries,
        (SELECT count(*)::int FROM pact.webhook_deliveries WHERE state='sending' AND available_at<now()) AS expired_deliveries,
        (SELECT count(*)::int FROM pact.webhook_deliveries WHERE state='pending' AND available_at<now()-interval '15 minutes') AS overdue_deliveries,
        (SELECT count(*)::int FROM pact.outbox WHERE state='failed') AS failed_outbox,
        (SELECT count(*)::int FROM pact.outbox o WHERE o.state='pending' AND o.available_at<now()-interval '15 minutes' AND NOT EXISTS (SELECT 1 FROM pact.outbox_deferred d WHERE d.id=o.id AND d.until='infinity')) AS overdue_outbox,
        (SELECT count(*)::int FROM pact.outbox_deferred WHERE until='infinity') AS set_aside_outbox,
        (SELECT count(*)::int FROM pact.stream_leases WHERE expires_at>now()) AS live_streams`)).rows[0];
    console.log(JSON.stringify({event:"runtime.health",...status,pool:{total:pool.totalCount,idle:pool.idleCount,waiting:pool.waitingCount}}));
    if(status.failed_deliveries||status.expired_deliveries||status.overdue_deliveries||status.failed_outbox||status.overdue_outbox||status.set_aside_outbox)process.exitCode=1;
}catch{console.error(JSON.stringify({event:"runtime.health",status:"unavailable"}));process.exitCode=1;}
finally{await database().end();}
