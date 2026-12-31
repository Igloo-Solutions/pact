import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Deployment startup may need to wake a hosted database. Interactive request
// deadlines must not determine whether an otherwise healthy release can migrate.
const env = {
    ...process.env,
    PACT_DB_CONNECT_TIMEOUT_MS: process.env.PACT_MIGRATION_CONNECT_TIMEOUT_MS || "15000",
    PACT_DB_STATEMENT_TIMEOUT_MS: process.env.PACT_MIGRATION_STATEMENT_TIMEOUT_MS || "120000",
    PACT_DB_LOCK_TIMEOUT_MS: process.env.PACT_MIGRATION_LOCK_TIMEOUT_MS || "30000",
};
const root = fileURLToPath(new URL("../", import.meta.url));
// Legacy public-schema migrations (accounts, credentials, imported wiki) run first; the
// checksummed platform migrations that reference those tables follow.
for (const stage of ["legacy", "platform"]) {
    const args = ["--import", "tsx", `scripts/migrate-${stage}.ts`];
    const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: "inherit" });
    if (result.error || result.status !== 0) {
        console.error(JSON.stringify({ event: "migration.failed", stage, signal: result.signal }));
        process.exit(result.status || 1);
    }
}
