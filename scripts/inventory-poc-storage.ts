import { database } from "../src/modules/db";
import { storageQuota } from "../src/modules/pocs/accounting";
import { storedObjects } from "../src/modules/pocs/storage";

// Read-only operating report. No deletion API is imported or exposed.
const pool = database();
try {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    let objects = 0, physicalBytes = 0, unreferenced = 0;
    const candidates: string[] = [];
    let batch: { sha256: string; bytes: number; modified: Date | undefined }[] = [];
    async function inspect() {
        // Retained POC versions and attachments still on a task reference objects; removed attachments do not.
        const rows = (await pool.query("SELECT DISTINCT f->>'sha256' sha FROM pact.poc_versions CROSS JOIN LATERAL jsonb_array_elements(manifest) f WHERE f->>'sha256'=ANY($1::text[]) UNION SELECT sha256 FROM pact.attachments WHERE removed_at IS NULL AND sha256=ANY($1::text[])", [batch.map(object => object.sha256)])).rows;
        const referenced = new Set(rows.map(row => row.sha));
        for (const object of batch) {
            objects++; physicalBytes += object.bytes;
            if (!referenced.has(object.sha256)) {
                unreferenced++;
                if (object.modified && object.modified.getTime() < cutoff && candidates.length < 1000) candidates.push(object.sha256);
            }
        }
        batch = [];
    }
    for await (const object of storedObjects()) {
        batch.push(object);
        if (batch.length === 1000) await inspect();
    }
    if (batch.length) await inspect();
    // Missing objects are established by the checksum verifier/restore rehearsal;
    // listing alone cannot provide an atomic snapshot while check-ins run.
    const retained = (await pool.query("SELECT count(*)::int versions, COALESCE(sum(total_bytes),0)::text bytes FROM pact.poc_versions")).rows[0];
    console.log(JSON.stringify({ mode: "read-only", objects, physicalBytes, retainedVersions: retained.versions, retainedBytes: retained.bytes, quotaBytes: storageQuota(), unreferenced, olderThan24HoursSample: candidates, sampleLimit: 1000, missingObjects: "not checked", warning: "Candidates are advisory. Recheck all retained-version references with check-ins stopped before any operator-authorized cleanup." }, null, 2));
} catch {
    console.error("POC storage inventory failed; no objects were changed.");
    process.exitCode = 1;
} finally { await pool.end(); }
