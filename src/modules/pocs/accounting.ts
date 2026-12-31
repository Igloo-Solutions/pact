import { fail, type Transaction } from "../db";
import { boundedSetting } from "../runtime-config";

/** Retained-version bytes count every immutable version, including repeated files. */
export function storageQuota() {
    return boundedSetting(process.env.POC_RETAINED_BYTES_LIMIT, 10 * 1024 ** 3, Number.MAX_SAFE_INTEGER);
}

export async function checkStorageQuota(tx: Transaction, incomingBytes: number, serialize = false) {
    if (serialize) await tx.query("SELECT pg_advisory_xact_lock(73489212)");
    const used = BigInt((await tx.query("SELECT COALESCE(sum(total_bytes),0)::text bytes FROM pact.poc_versions")).rows[0].bytes);
    if (used + BigInt(incomingBytes) > BigInt(storageQuota())) {
        fail("VALIDATION_ERROR", "POC retained storage quota reached. Ask an administrator to review storage capacity before checking in another version.");
    }
}
