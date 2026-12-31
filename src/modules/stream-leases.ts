import { database, fail, id, transaction } from "./db";
import { actorId, type Actor } from "./identity";
import { boundedSetting } from "./runtime-config";

/** PostgreSQL admission serializes limits across replicas; a crashed server loses its lease. */
export async function acquireStream(actor: Actor) {
    return transaction(async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(73489211)");
        await tx.query("DELETE FROM pact.stream_leases WHERE expires_at<=now()");
        const counts = (await tx.query("SELECT count(*)::int total,count(*) FILTER(WHERE actor=$1)::int personal FROM pact.stream_leases", [actorId(actor)])).rows[0];
        if (counts.total >= boundedSetting(process.env.PACT_STREAM_INSTANCE_LIMIT, 100, 1000) ||
            counts.personal >= boundedSetting(process.env.PACT_STREAM_ACTOR_LIMIT, 3, 20)) fail("RATE_LIMITED", "Too many live feeds; close another feed and retry");
        const lease = id();
        await tx.query("INSERT INTO pact.stream_leases(id,actor,expires_at) VALUES($1,$2,now()+interval '90 seconds')", [lease, actorId(actor)]);
        return lease;
    });
}
export async function renewStream(lease: string) {
    return !!(await database().query("UPDATE pact.stream_leases SET expires_at=now()+interval '90 seconds' WHERE id=$1 AND expires_at>now()", [lease])).rowCount;
}
export async function releaseStream(lease: string) {
    await database().query("DELETE FROM pact.stream_leases WHERE id=$1", [lease]);
}
