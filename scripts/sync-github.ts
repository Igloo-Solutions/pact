import { syncRepositories } from '../src/modules/integrations/repository-sync';
import { database } from '../src/modules/db';
// A fresh cron process may need to wake the database; browser deadlines stay unchanged.
process.env.PACT_DB_CONNECT_TIMEOUT_MS ||= '15000';
try {
    // Drain at most 100 due repositories per daily run, in bounded batches.
    for (let batch=0; batch<20; batch++) {
        const result=await syncRepositories();
        console.log(JSON.stringify(result));
        if (!('attempted' in result) || result.attempted<5) break;
    }
} finally { await database().end(); }
