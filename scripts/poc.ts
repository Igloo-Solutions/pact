import { mkdir, readFile, readdir, writeFile, lstat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { unpack, pack, safePath, CHECKOUT_FILE, MAX_EXPANDED, MAX_FILES, MAX_ARCHIVE, digest } from "../src/modules/pocs/archive";

const [command, ...tokens] = process.argv.slice(2);
const args: Record<string, string> = {};
for (let i = 0; i < tokens.length; i += 2) {
    if (!tokens[i].startsWith("--") || !tokens[i + 1] || tokens[i + 1].startsWith("--")) throw new Error("Options require --name value");
    args[tokens[i].slice(2)] = tokens[i + 1];
}
if (!["checkout", "checkin", "create"].includes(command)) {
    console.log("PACT_URL and PACT_API_KEY come from your environment. Never put credentials in the POC.\n\nnpm run poc -- create --board UUID --title Name\nnpm run poc -- checkout --id UUID --directory ./new-folder [--revision 2]\nnpm run poc -- checkin --directory ./folder --summary 'What changed' [--entrypoint start.html]\nFor a new project add --id UUID --base 0. For source-only check-in use --entrypoint none.");
    process.exit(0);
}
const origin = new URL(process.env.PACT_URL ?? "");
if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash || (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname)))) throw new Error("PACT_URL must be an HTTPS origin, or a loopback HTTP origin");
if (!process.env.PACT_API_KEY) throw new Error("Set PACT_API_KEY in your environment");
async function request(route: string, init: RequestInit = {}) {
    if (!route.startsWith("/") || route.startsWith("//")) throw new Error("Invalid transfer path");
    const response = await fetch(new URL(route, origin), { ...init, redirect: "error", headers: { Authorization: `Bearer ${process.env.PACT_API_KEY}`, ...init.headers } });
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error?.message ?? `PACT request failed (${response.status})`);
    }
    return response;
}
async function operation(name: string, input: unknown) {
    return (await (await request("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: name, input }) })).json()).data;
}
function uuid(value: string) { if (!/^[a-f0-9-]{36}$/i.test(value)) throw new Error("Provide a PACT UUID"); return value; }
if (command === "create") {
    const result = await operation("pocs.create", { boardId: uuid(args.board), title: args.title, description: args.description ?? "", idempotencyKey: args.key ?? randomUUID() });
    console.log(JSON.stringify({ pocId: result.id, baseRevision: 0, next: "Build locally, then check in the complete folder with --id and --base 0" }, null, 2));
} else if (command === "checkout") {
    if (!args.directory) throw new Error("Provide a new --directory");
    const directory = path.resolve(args.directory);
    try { if ((await readdir(directory)).length) throw new Error("Checkout directory must be empty"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const result = await operation("pocs.checkout", { pocId: uuid(args.id), revision: args.revision ? Number(args.revision) : undefined });
    const response = await request(result.downloadPath), bytes = Buffer.from(await response.arrayBuffer());
    const bundle = await unpack(bytes);
    if (response.headers.get("x-pact-poc") !== args.id || Number(response.headers.get("x-pact-revision")) !== result.baseRevision) throw new Error("Checkout identity mismatch");
    await mkdir(directory, { recursive: true });
    for (const file of bundle.files) { const target = path.join(directory, safePath(file.path)); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, file.bytes, { flag: "wx" }); }
    await writeFile(path.join(directory, CHECKOUT_FILE), JSON.stringify({ pocId: args.id, baseRevision: result.baseRevision, manifestHash: result.manifestHash }, null, 2), { flag: "wx" });
    console.log(`Checked out revision ${result.baseRevision} into ${directory}. Edit locally; the current server version is ${result.currentRevision}.`);
} else {
    if (!args.directory || !args.summary) throw new Error("Provide --directory and --summary");
    const directory = path.resolve(args.directory);
    const metadata = await readFile(path.join(directory, CHECKOUT_FILE), "utf8").then(JSON.parse).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; });
    const pocId = uuid(args.id ?? metadata?.pocId), base = args.base === undefined ? metadata?.baseRevision : Number(args.base);
    if (!Number.isSafeInteger(base) || base < 0) throw new Error("Keep checkout metadata, or provide --id and --base 0 for a new POC");
    if (metadata && (metadata.pocId !== pocId || metadata.baseRevision !== base)) throw new Error("Do not change the checkout base. Download the newer version and reconcile locally.");
    const files: { path: string; bytes: Buffer }[] = []; let total = 0;
    async function walk(relative: string) {
        for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
            if ([CHECKOUT_FILE, ".pact-checkin.json", ".git", ".next", "node_modules"].includes(entry.name) || /^\.env(?:\.|$)/i.test(entry.name)) continue;
            const name = relative ? `${relative}/${entry.name}` : entry.name;
            if (entry.isSymbolicLink()) throw new Error(`Remove symbolic link: ${name}`);
            if (entry.isDirectory()) { safePath(name); await walk(name); }
            else if (entry.isFile()) { safePath(name); const info = await lstat(path.join(directory, name)); if (!info.isFile() || info.isSymbolicLink()) throw new Error("Only regular files may be uploaded"); total += info.size; if (info.size > MAX_ARCHIVE || total > MAX_EXPANDED || files.length >= MAX_FILES) throw new Error("POC exceeds bundle limits"); files.push({ path: name, bytes: await readFile(path.join(directory, name)) }); }
            else throw new Error(`Unsupported file: ${name}`);
        }
    }
    await walk("");
    const bytes = await pack(files);
    if (bytes.length > MAX_ARCHIVE) throw new Error("ZIP exceeds 25 MiB");
    const query = new URLSearchParams({ base: String(base), summary: args.summary });
    if (args.entrypoint) query.set("entrypoint", args.entrypoint === "none" ? "" : args.entrypoint);
    const fingerprint = digest(Buffer.concat([bytes, Buffer.from(query.toString())]));
    const retryPath = path.join(directory, ".pact-checkin.json");
    const previous = await readFile(retryPath, "utf8").then(JSON.parse).catch(() => null);
    const retry = { fingerprint, key: previous?.fingerprint === fingerprint ? previous.key : randomUUID() };
    await writeFile(retryPath, JSON.stringify(retry));
    const result = (await (await request(`/api/pocs/${pocId}/checkin?${query}`, { method: "POST", headers: { "Content-Type": "application/zip", "Idempotency-Key": retry.key }, body: new Uint8Array(bytes) })).json()).data;
    await writeFile(path.join(directory, CHECKOUT_FILE), JSON.stringify({ pocId, baseRevision: result.revision, manifestHash: result.manifestHash }, null, 2));
    console.log(`Checked in revision ${result.revision}. No wiki content or approval state changed.`);
}
