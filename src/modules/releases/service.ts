import { z } from "zod";
import { authorize, type Actor } from "../identity";
import { fail, hash, transaction, type Transaction } from "../db";
import { runningBuild } from "./build";
import { CURRENT_RELEASE, CURRENT_VERSION, RELEASES, releaseDefinition, releaseVersion, type ReleaseDefinition, type ReleasePage } from "./catalog";

/** Only the running web application records that it has this code. A worker cannot activate a release. */
export async function recordWebRelease(tx: Transaction, input: ReleaseDefinition = CURRENT_RELEASE) {
    const definition = releaseDefinition.parse(input), fingerprint = hash(definition);
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.releases',0))");
    const existing = (await tx.query("SELECT content_hash FROM pact.releases WHERE version=$1", [definition.version])).rows[0];
    if (existing && existing.content_hash !== fingerprint) fail("VERSION_CONFLICT", "This PACT version already has different release notes. Add a new version.");
    if (!existing) await tx.query("INSERT INTO pact.releases(version,title,changes,content_hash) VALUES($1,$2,$3,$4)",
        [definition.version, definition.title, JSON.stringify(definition.changes), fingerprint]);
}
let registration: Promise<void> | undefined;
export function observeRunningRelease() {
    registration ??= transaction(tx => recordWebRelease(tx)).catch(error => { registration = undefined; throw error; });
    return registration;
}
export const listReleasesInput = z.object({ version: releaseVersion.optional(), offset: z.number().int().nonnegative().max(100000).default(0), limit: z.number().int().min(1).max(100).default(20) }).strict();
export async function listReleases(actor: Actor, input: unknown): Promise<ReleasePage> {
    const args = listReleasesInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor).catch(() => authorize(tx, actor, false, undefined, false, "wiki"));
        // The complete catalog remains readable on a clean install; observation dates come only from this instance.
        const rows = (await tx.query(`SELECT * FROM (
            SELECT version,title,changes,observed_at FROM pact.releases
            UNION ALL SELECT c.version,c.title,c.changes,NULL::timestamptz
            FROM jsonb_to_recordset($1::jsonb) AS c(version text,title text,changes jsonb)
            WHERE NOT EXISTS (SELECT 1 FROM pact.releases WHERE version=c.version)
        ) r WHERE ($2::text IS NULL OR version=$2)
        ORDER BY split_part(version,'.',1)::int DESC,split_part(version,'.',2)::int DESC,split_part(version,'.',3)::int DESC
        LIMIT $3 OFFSET $4`, [JSON.stringify(RELEASES.map(entry => releaseDefinition.parse(entry))), args.version ?? null, args.limit + 1, args.offset])).rows;
        return { currentVersion: CURRENT_VERSION, currentCommit: runningBuild().commit, data: rows.slice(0, args.limit).map(row => ({ version: row.version, title: row.title,
            changes: row.changes, observedAt: row.observed_at?.toISOString() ?? null, current: row.version === CURRENT_VERSION })),
            nextOffset: rows.length > args.limit ? args.offset + args.limit : null };
    });
}
