import { transaction } from "../modules/db";
import { CURRENT_VERSION } from "../modules/releases/catalog";

/** Bounded, retry-safe notices for the newest version observed by the web app. Storage ignores alert mutes. */
export async function announceRelease(version = CURRENT_VERSION) {
    if (process.env.PACT_JOBS_ENABLED !== "true") return { disabled: true };
    return transaction(async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.releases',0))");
        const latest = (await tx.query(`SELECT id,version,title FROM pact.releases
            ORDER BY split_part(version,'.',1)::int DESC,split_part(version,'.',2)::int DESC,split_part(version,'.',3)::int DESC LIMIT 1`)).rows[0];
        if (!latest) return { waitingForWeb: true, notified: 0 };
        if (latest.version !== version) return { superseded: true, notified: 0 };
        const result = await tx.query(`INSERT INTO pact.notifications(id,event_id,user_id,category,data)
            SELECT gen_random_uuid(),$1,u.id::text,'releases',$2::jsonb FROM users u WHERE NOT COALESCE(u.disabled,false)
            AND NOT EXISTS (SELECT 1 FROM pact.notifications n WHERE n.event_id=$1 AND n.user_id=u.id::text)
            ORDER BY u.id LIMIT 100 ON CONFLICT(event_id,user_id) DO NOTHING`,
            [latest.id, JSON.stringify({ title: `PACT ${latest.version}: ${latest.title}`, operation: "release.published", version: latest.version, reason: "release" })]);
        return { version: latest.version, notified: result.rowCount ?? 0 };
    });
}
