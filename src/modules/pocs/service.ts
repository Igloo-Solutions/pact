import { z } from "zod";
import { transaction, receipt, fail, id, hash, DomainError, type Transaction } from "../db";
import { authorize, actorId, keyBoardIds, type Actor } from "../identity";
import { unpack, pack, safePath, MAX_ARCHIVE, MAX_EXPANDED, MAX_FILES } from "./archive";
import { putFile, getFile, storageReady, transferFiles } from "./storage";
import { checkStorageQuota } from "./accounting";
import { event } from "../tasks/service";

export type Poc = { id: string; board_id: string; title: string; description: string; current_revision: number; metadata_version: number };
export type ManifestFile = { path: string; sha256: string; size: number };
export type PocVersion = { poc_id: string; revision: number; base_revision: number; manifest: ManifestFile[]; manifest_hash: string; entrypoint: string | null; summary: string; actor: string; total_bytes: string; created_at: string };
export type PocSummary = Poc & { board_name: string; updated_at: string; entrypoint: string | null; page_count: number; file_count: number; total_bytes: string | null; actor_name: string | null };
export type PocVersionSummary = Omit<PocVersion, "manifest"> & { pages: string[]; file_count: number; actor_name: string };
const isPage = (path: string) => /\.html?$/i.test(path);
// With no start page named, open index.html when the project has one, otherwise its shallowest HTML file.
export function defaultEntrypoint(paths: string[]) {
    const pages = paths.filter(isPage).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
    return pages.find(path => path.toLowerCase() === "index.html") ?? pages[0] ?? null;
}
// Readable names for "user:<id>", "agent:<id>" and "key:<keyId>:<userId>" actors.
const actorName = (column: string) => `COALESCE(
    (SELECT COALESCE(NULLIF(u.display_name,''), '@'||u.handle, split_part(u.email,'@',1)) FROM users u WHERE ${column} ~ '^(user|key):' AND u.id::text=regexp_replace(${column},'^.*:','')),
    (SELECT COALESCE('@'||a.handle, a.name) FROM pact.agents a WHERE ${column} LIKE 'agent:%' AND a.id::text=substr(${column},7)),
    ${column})`;
// One statement of the upload contract, returned by pocs.create and pocs.checkout so a connecting agent never has to guess it.
export const checkinContract = (pocId: string) => ({
    method: "POST", path: `/api/pocs/${pocId}/checkin`,
    body: "The raw ZIP of the project exactly as built. PACT stores and shows every file unchanged and adds nothing, so do not add index pages, manifests or notes for PACT. The ZIP is the whole request body. Multipart or form uploads are refused with 415. Send binary unchanged: curl --data-binary @poc.zip, never -d.",
    headers: { Authorization: "Bearer <the same PACT key, with pocs:write and this board allowed>", "Content-Type": "application/zip", "Idempotency-Key": "Required. Any unique string; reuse it to retry the same ZIP, change it when the contents change." },
    query: { summary: "Required, 1-2000 characters, URL-encoded.", base: "0 for the first check-in; otherwise the version you started from (the X-PACT-Revision header of the download).", entrypoint: "Optional. The HTML file a viewer opens first. Omitted: index.html if present, otherwise the shallowest HTML file. Send it empty for a source-only check-in without a preview." },
    limits: { zipBytes: MAX_ARCHIVE, fileBytes: MAX_ARCHIVE, expandedBytes: MAX_EXPANDED, files: MAX_FILES },
    zip: ["Project files at the ZIP root, no enclosing folder. Only the project's own files; PACT needs no extra index page or manifest.", "Entry names use forward slashes. ZIPs from PowerShell Compress-Archive or .NET Framework store backslashes and are refused; build with 7-Zip, tar -a, zip or the helper.", "Stored or deflate compression only. No encryption, symlinks, multi-disk archives, or names that differ only by case.", "Leave out .git, .next, node_modules, .env files and key material (.pem, .key, .p12, .pfx, id_rsa, id_ed25519).", "A static preview runs only bundled relative assets: no CDN, external requests, forms or server code."],
    helper: `From a PACT repository clone with PACT_URL and PACT_API_KEY set: npm run poc -- checkin --directory ./project --id ${pocId} --base 0 --summary "What changed". It builds a valid ZIP and sends it.`,
    errors: "413 is over a size limit. 415 is a wrong Content-Type. 422 names the rule the ZIP broke. 409 VERSION_CONFLICT means a newer version exists: check it out, reconcile locally and check in from that base.",
});
async function boardAccess(tx: Transaction, actor: Actor, boardId: string, write = false) {
    await authorize(tx, actor, write, boardId, false, "pocs");
    const board = (await tx.query("SELECT id,archived FROM pact.boards WHERE id=$1", [boardId])).rows[0];
    if (!board) fail("NOT_FOUND", "Board not found");
    if (write && board.archived) fail("VALIDATION_ERROR", "Restore the board before changing its POCs");
}
async function pocAccess(tx: Transaction, actor: Actor, pocId: string, write = false): Promise<Poc> {
    const poc = (await tx.query(`SELECT * FROM pact.pocs WHERE id=$1${write ? " FOR UPDATE" : ""}`, [pocId])).rows[0];
    if (!poc) { await authorize(tx, actor, write, undefined, false, "pocs"); fail("NOT_FOUND", "POC not found"); }
    await boardAccess(tx, actor, poc.board_id, write); return poc;
}
export const listPocsInput = z.object({ boardId: z.string().uuid().optional(), search: z.string().max(200).default(""), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50) }).strict();
export async function listPocs(actor: Actor, input: unknown) {
    const args = listPocsInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor, false, args.boardId, false, "pocs");
        const allowed = actor.keyId ? await keyBoardIds(tx, actor.keyId) : null;
        const boards = (await tx.query("SELECT id,name,archived FROM pact.boards WHERE ($1::jsonb IS NULL OR $1::jsonb ? id::text) ORDER BY name,id", [allowed ? JSON.stringify(allowed) : null])).rows;
        const items: PocSummary[] = (await tx.query(`SELECT p.*, b.name board_name, v.entrypoint, v.total_bytes, ${actorName("v.actor")} actor_name,
                COALESCE(jsonb_array_length(v.manifest),0) file_count,
                (SELECT count(*)::int FROM jsonb_array_elements(v.manifest) f WHERE f->>'path' ~* '\\.html?$') page_count
            FROM pact.pocs p JOIN pact.boards b ON b.id=p.board_id LEFT JOIN pact.poc_versions v ON v.poc_id=p.id AND v.revision=p.current_revision
            WHERE ($1::uuid IS NULL OR p.board_id=$1) AND ($2::jsonb IS NULL OR $2::jsonb ? p.board_id::text) AND p.title ILIKE $3 ORDER BY p.updated_at DESC,p.id LIMIT $4 OFFSET $5`, [args.boardId, allowed ? JSON.stringify(allowed) : null, `%${args.search}%`, args.limit + 1, args.offset])).rows;
        return { data: items.slice(0, args.limit), nextOffset: items.length > args.limit ? args.offset + args.limit : null, boards, storageReady: storageReady() };
    });
}
export const createPocInput = z.object({ boardId: z.string().uuid(), title: z.string().trim().min(1).max(200), description: z.string().max(5000).default(""), idempotencyKey: z.string() }).strict();
export async function createPoc(actor: Actor, input: unknown) {
    const args = createPocInput.parse(input);
    return transaction(async tx => {
        await boardAccess(tx, actor, args.boardId, true);
        return receipt(tx, actorId(actor), "pocs.create", args.idempotencyKey, args, async () => (await tx.query("INSERT INTO pact.pocs(id,board_id,title,description,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *", [id(), args.boardId, args.title, args.description, actorId(actor)])).rows[0]);
    }).then(poc => ({ ...poc, checkin: checkinContract(poc.id) }));
}
/** Title and description edits. Requires the same board write grant as check-in; the files are untouched. */
export const updatePocInput = z.object({
    pocId: z.string().uuid(),
    expectedMetadataVersion: z.number().int().positive().describe("The POC's metadata_version as read from pocs.get or pocs.list; a stale value answers VERSION_CONFLICT"),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(5000).optional().describe("The full new description; an empty string clears it"),
    idempotencyKey: z.string().min(1).max(200),
}).strict();
export async function updatePoc(actor: Actor, input: unknown) {
    const args = updatePocInput.parse(input);
    if (args.title === undefined && args.description === undefined) fail("VALIDATION_ERROR", "Send a title, a description or both");
    return transaction(async tx => {
        const poc = await pocAccess(tx, actor, args.pocId, true);
        return receipt(tx, actorId(actor), "pocs.update", args.idempotencyKey, args, async () => {
            if (poc.metadata_version !== args.expectedMetadataVersion) fail("VERSION_CONFLICT", "This POC's title or description changed since you read it. Read it again and reapply your edit.", { currentMetadataVersion: poc.metadata_version, expectedMetadataVersion: args.expectedMetadataVersion });
            const next = { title: args.title ?? poc.title, description: args.description ?? poc.description };
            const changed = (["title", "description"] as const).filter(field => next[field] !== poc[field]);
            if (!changed.length) return { ...poc, changed };
            const updated: Poc = (await tx.query("UPDATE pact.pocs SET title=$2,description=$3,metadata_version=metadata_version+1,updated_at=now() WHERE id=$1 RETURNING *", [poc.id, next.title, next.description])).rows[0];
            // The board feed is readable with task access alone, so the entry names what changed, not the text.
            await event(tx, actor, poc.board_id, null, "pocs.update", { pocId: poc.id, metadataVersion: updated.metadata_version, changed });
            return { ...updated, changed };
        });
    });
}
export const getPocInput = z.object({ pocId: z.string().uuid(), offset: z.number().int().min(0).default(0) }).strict();
export async function getPoc(actor: Actor, input: unknown) {
    const args = getPocInput.parse(input);
    return transaction(async tx => {
        const poc = await pocAccess(tx, actor, args.pocId);
        const versions: PocVersionSummary[] = (await tx.query(`SELECT poc_id,revision,base_revision,manifest_hash,entrypoint,summary,actor,total_bytes,created_at, ${actorName("actor")} actor_name,
                jsonb_array_length(manifest) file_count,
                COALESCE((SELECT jsonb_agg(f->>'path' ORDER BY f->>'path') FROM jsonb_array_elements(manifest) f WHERE f->>'path' ~* '\\.html?$'),'[]') pages
            FROM pact.poc_versions WHERE poc_id=$1 ORDER BY revision DESC LIMIT 51 OFFSET $2`, [poc.id, args.offset])).rows;
        const board = (await tx.query("SELECT name FROM pact.boards WHERE id=$1", [poc.board_id])).rows[0];
        return { ...poc, board_name: board.name as string, versions: versions.slice(0, 50), nextOffset: versions.length > 50 ? args.offset + 50 : null };
    });
}
export async function getVersion(actor: Actor, pocId: string, revision?: number): Promise<{ poc: Poc; version: PocVersion }> {
    z.string().uuid().parse(pocId);
    if (revision !== undefined) z.number().int().positive().parse(revision);
    return transaction(async tx => {
        const poc = await pocAccess(tx, actor, pocId);
        const version = (await tx.query("SELECT * FROM pact.poc_versions WHERE poc_id=$1 AND revision=$2", [pocId, revision ?? poc.current_revision])).rows[0];
        if (!version) fail("NOT_FOUND", "POC version not found");
        return { poc, version };
    });
}
export const checkoutPocInput = z.object({ pocId: z.string().uuid(), revision: z.number().int().positive().optional() }).strict();
export async function checkout(actor: Actor, input: unknown) {
    const args = checkoutPocInput.parse(input);
    const { poc, version } = await getVersion(actor, args.pocId, args.revision);
    return { pocId: poc.id, title: poc.title, baseRevision: version.revision, currentRevision: poc.current_revision, manifestHash: version.manifest_hash, downloadPath: `/api/pocs/${poc.id}/versions/${version.revision}/archive`, checkinPath: `/api/pocs/${poc.id}/checkin`, checkin: checkinContract(poc.id), instructions: "Download the complete ZIP over authenticated HTTP; it holds exactly the checked-in files and nothing else. Extract it into a new local directory, edit locally, then check in the complete POC over HTTP with base set to this baseRevision. Checkout is not a lock. No file editing or archive bytes through MCP. Checking in never approves wiki changes." };
}
export async function checkin(actor: Actor, pocId: string, bytes: Buffer, input: unknown) {
    z.string().uuid().parse(pocId);
    const args = z.object({ baseRevision: z.number().int().min(0).optional(), summary: z.string().trim().min(1).max(2000), entrypoint: z.string().max(240).nullable().optional(), idempotencyKey: z.string().min(1).max(200) }).strict().parse(input);
    // Deny unauthorized uploads before decompression or object writes.
    await transaction(tx => pocAccess(tx, actor, pocId, true));
    const bundle = await unpack(bytes).catch(error => { if (error instanceof DomainError) throw error; fail("VALIDATION_ERROR", `ZIP could not be read safely: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`); });
    if (!bundle.files.length) fail("VALIDATION_ERROR", "The ZIP contains no project files");
    if (bundle.checkout && (bundle.checkout.pocId !== pocId || args.baseRevision !== undefined && args.baseRevision !== bundle.checkout.baseRevision)) fail("VERSION_CONFLICT", "Checkout metadata does not match this POC or base version");
    const baseRevision = bundle.checkout?.baseRevision ?? args.baseRevision;
    if (baseRevision === undefined) fail("VALIDATION_ERROR", "Include .pact-checkout.json or specify the version you started from");
    const entrypoint = args.entrypoint === undefined ? defaultEntrypoint(bundle.files.map(file => file.path)) : args.entrypoint === null ? null : safePath(args.entrypoint);
    if (entrypoint && (!isPage(entrypoint) || !bundle.files.some(file => file.path === entrypoint))) fail("VALIDATION_ERROR", "Choose a start page that is an HTML file in the ZIP, or check in as source-only");
    const manifest: ManifestFile[] = bundle.files.map(file => ({ path: file.path, sha256: file.sha256, size: file.bytes.length }));
    const manifestHash = hash(manifest), request = { pocId, baseRevision, manifestHash, entrypoint, summary: args.summary };
    if ((await pack(bundle.files)).length > MAX_ARCHIVE) fail("VALIDATION_ERROR", "The downloadable bundle exceeds 25 MiB; reduce its size before check-in");
    const totalBytes = manifest.reduce((sum, file) => sum + file.size, 0);
    // Avoid object writes for known retries, stale bases and exhausted quotas. The
    // commit transaction repeats these checks because uploads do not hold DB locks.
    const replay = await transaction(async tx => {
        const poc = await pocAccess(tx, actor, pocId, true);
        const old = (await tx.query("SELECT request_hash,result FROM pact.receipts WHERE actor=$1 AND operation='pocs.checkin' AND key=$2", [actorId(actor), args.idempotencyKey])).rows[0];
        if (old) {
            if (old.request_hash !== hash(request)) fail("IDEMPOTENCY_CONFLICT", "This key was used with different input");
            return old.result;
        }
        if (poc.current_revision !== baseRevision) fail("VERSION_CONFLICT", "A newer version was checked in. Download it and reconcile locally.", { currentRevision: poc.current_revision, baseRevision });
        await checkStorageQuota(tx, totalBytes);
        return null;
    });
    if (replay) return replay;
    // Files are immutable and shared by content hash. A failed DB commit can leave unreferenced objects, never a visible half-version.
    await transferFiles([...new Map(bundle.files.map(file => [file.sha256, file])).values()], file => putFile(file.sha256, file.bytes));
    return transaction(async tx => {
        const poc = await pocAccess(tx, actor, pocId, true);
        return receipt(tx, actorId(actor), "pocs.checkin", args.idempotencyKey, request, async () => {
            if (poc.current_revision !== baseRevision) fail("VERSION_CONFLICT", "A newer version was checked in. Download it and reconcile locally; your uploaded files have not replaced it.", { currentRevision: poc.current_revision, baseRevision });
            await checkStorageQuota(tx, totalBytes, true);
            const revision = baseRevision + 1;
            const version = (await tx.query("INSERT INTO pact.poc_versions(poc_id,revision,base_revision,manifest,manifest_hash,entrypoint,summary,actor,total_bytes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *", [pocId, revision, baseRevision, JSON.stringify(manifest), manifestHash, entrypoint, args.summary, actorId(actor), manifest.reduce((sum, file) => sum + file.size, 0)])).rows[0];
            await tx.query("UPDATE pact.pocs SET current_revision=$2,updated_at=now() WHERE id=$1", [pocId, revision]);
            return { pocId, revision, baseRevision, manifestHash, entrypoint, summary: version.summary, totalBytes: Number(version.total_bytes) };
        });
    });
}
export async function download(actor: Actor, pocId: string, revision: number) {
    const { version } = await getVersion(actor, pocId, revision);
    const files = await transferFiles(version.manifest, async file => ({ path: file.path, bytes: await getFile(file.sha256) }));
    // Exactly the checked-in files. The revision travels in response headers, never inside the project.
    return pack(files);
}
