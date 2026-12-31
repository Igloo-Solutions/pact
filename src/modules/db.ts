import { Pool, type PoolClient } from "pg";
import { randomUUID, createHash } from "node:crypto";
import { poolOptions } from "./runtime-config";
import { connectWithRetry } from './connection-retry';

const globalDb = globalThis as typeof globalThis & { pactPool?: Pool };
export function database() {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
    if (!globalDb.pactPool) {
        globalDb.pactPool = new Pool({ connectionString: process.env.DATABASE_URL, ...poolOptions() });
        globalDb.pactPool.on("error", () => console.error(JSON.stringify({ event: "database.idle_connection_failed" })));
    }
    return globalDb.pactPool;
}
export type Transaction = PoolClient;
export async function transaction<T>(run: (tx: Transaction) => Promise<T>, connectionAttempts = 1): Promise<T> {
    const tx = await connectWithRetry(() => database().connect(), connectionAttempts);
    try { await tx.query("BEGIN"); const result = await run(tx); await tx.query("COMMIT"); return result; }
    catch (error) { await tx.query("ROLLBACK"); throw error; }
    finally { tx.release(); }
}
export class DomainError extends Error {
    constructor(public code: string, message: string, public details?: unknown) { super(message); }
}
export function fail(code: string, message: string, details?: unknown): never { throw new DomainError(code, message, details); }
export function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
    return JSON.stringify(value);
}
export const hash = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex");
export const id = () => randomUUID();

export async function receipt<T>(tx: Transaction, actor: string, operation: string, key: string, input: unknown, run: () => Promise<T>): Promise<T> {
    if (!key || key.length > 200) fail("VALIDATION_ERROR", "An idempotency key of at most 200 characters is required");
    const identity = `${actor}:${operation}:${key}`;
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [identity]);
    const old = (await tx.query("SELECT request_hash,result FROM pact.receipts WHERE actor=$1 AND operation=$2 AND key=$3", [actor,operation,key])).rows[0];
    const digest = hash(input);
    if (old) { if (old.request_hash !== digest) fail("IDEMPOTENCY_CONFLICT", "This key was used with different input"); return old.result as T; }
    const result = await run();
    await tx.query("INSERT INTO pact.receipts(actor,operation,key,request_hash,result) VALUES($1,$2,$3,$4,$5)", [actor,operation,key,digest,JSON.stringify(result)]);
    return result;
}
