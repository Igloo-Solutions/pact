import { readFile } from "node:fs/promises";
import { database, transaction } from "../src/modules/db";
/** Run migration 0043's record-and-rewrite step again. It is idempotent: tasks already rewritten are left as they are and
 *  nothing new is recorded for them. Run it once after the new release serves, in case the previous release created a
 *  task with an earlier decision form while the migration ran. */
const source = (await readFile(new URL("../src/modules/migrations/0043-decision-visibility.sql", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const start = source.indexOf("CREATE TABLE IF NOT EXISTS pact.decision_form_upgrade");
if (start < 0) throw new Error("Migration 0043 no longer has its record-and-rewrite step; update this script");
const step = source.slice(start);
// Live writers may hold task rows this step locks; PostgreSQL then ends one side with a deadlock, which is retried.
for (let attempt = 1; ; attempt++) {
    try {
        await transaction(async tx => {
            const before = Number((await tx.query("SELECT count(*) FROM pact.events WHERE actor='service:upgrade'")).rows[0].count);
            await tx.query(step);
            const after = Number((await tx.query("SELECT count(*) FROM pact.events WHERE actor='service:upgrade'")).rows[0].count);
            console.log(`Rewrote ${after - before} task(s) written by the earlier decision forms`);
        });
        break;
    } catch (error) {
        if ((error as { code?: string }).code !== "40P01" || attempt >= 5) throw error;
        console.log(`Deadlock with a live write; retrying (${attempt})`);
    }
}
await database().end();
