/**
 * Run the reviewed Monday import from a shell on the instance host, for operators without a browser session there.
 *
 *   npx tsx scripts/import-monday.ts <plan.json>                 dry run; prints the report and its hash
 *   npx tsx scripts/import-monday.ts <plan.json> --apply <hash>  apply the reviewed hash once
 *
 * plan.json: { "adminEmail", "boardId", "sourceBoardId", "archiveUrl", "itemsCsv": "<path>", "updatesCsv": "<path>",
 *              "mapping": {...}, "updatesMapping": {...} }. Keep the plan and CSVs outside the repository.
 * The acting administrator is resolved by email and must be an active admin; the same operation, validation,
 * receipts and legacy keys apply as in the Settings import. Nothing is written without --apply.
 */
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { database } from "../src/modules/db";
import { mondayImport } from "../src/modules/tasks/migration";
import type { Actor } from "../src/modules/identity";

const [planPath, flag, reviewedHash] = process.argv.slice(2);
if (!planPath) { console.error("Usage: import-monday.ts <plan.json> [--apply <hash>]"); process.exit(2); }
if (flag && (flag !== "--apply" || !reviewedHash)) { console.error("Use --apply <hash> with the hash from a dry run"); process.exit(2); }
const plan = JSON.parse(await readFile(planPath, "utf8")) as { adminEmail: string; boardId: string; sourceBoardId: string; archiveUrl: string; itemsCsv: string; updatesCsv?: string; mapping: unknown; updatesMapping?: unknown };
try {
    const admin = (await database().query("SELECT id::text AS id FROM users WHERE email=$1 AND role='admin' AND NOT COALESCE(disabled,false)", [plan.adminEmail])).rows[0];
    if (!admin) throw new Error(`No active administrator with email ${plan.adminEmail}`);
    const actor: Actor = { userId: admin.id, role: "admin", scopes: [], sectionScopes: [] };
    const input = {
        boardId: plan.boardId, sourceBoardId: plan.sourceBoardId, archiveUrl: plan.archiveUrl,
        csv: await readFile(plan.itemsCsv, "utf8"), updatesCsv: plan.updatesCsv ? await readFile(plan.updatesCsv, "utf8") : undefined,
        mapping: plan.mapping, updatesMapping: plan.updatesMapping ?? {},
        ...(reviewedHash ? { reviewedHash, idempotencyKey: randomUUID() } : {}),
    };
    const result = await mondayImport(actor, input);
    console.log(JSON.stringify(result, null, 2));
} finally { await database().end(); }
