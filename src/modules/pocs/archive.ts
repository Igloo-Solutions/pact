import yauzl from "yauzl";
import yazl from "yazl";
import { createHash } from "node:crypto";
import { fail } from "../db";

export const MAX_ARCHIVE = 25 * 1024 * 1024;
export const MAX_EXPANDED = 100 * 1024 * 1024;
export const MAX_FILES = 2000;
export const CHECKOUT_FILE = ".pact-checkout.json";
export type BundleFile = { path: string; bytes: Buffer; sha256: string };
export const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function safePath(name: string): string {
    // eslint-disable-next-line no-control-regex -- Control bytes are forbidden in archive paths.
    const unsafeCharacters = /[\\\x00-\x1f\x7f:]/;
    if (name !== CHECKOUT_FILE && name.toLowerCase().split("/").includes(CHECKOUT_FILE)) fail("VALIDATION_ERROR", "Reserved checkout metadata filename");
    if (!name || name.length > 240 || unsafeCharacters.test(name) || name.startsWith("/") || name.split("/").some(part => !part || part === "." || part === ".." || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail("VALIDATION_ERROR", "Unsafe archive path");
    if (name.split("/").some(part => [".git", ".next", "node_modules"].includes(part.toLowerCase()) || /^\.env(?:\.|$)/i.test(part) || /^(id_rsa|id_ed25519)$/i.test(part)) || /\.(pem|key|p12|pfx)$/i.test(name)) fail("VALIDATION_ERROR", "Remove credentials, dependencies and private configuration before check-in");
    return name;
}

export async function unpack(bytes: Buffer): Promise<{ files: BundleFile[]; checkout?: { pocId: string; baseRevision: number } }> {
    if (bytes.length > MAX_ARCHIVE) fail("VALIDATION_ERROR", "ZIP exceeds 25 MiB");
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
            if (error || !zip) return reject(new Error(error?.message ?? "Invalid ZIP archive"));
            let total = 0, count = 0, stopped = false;
            const files: BundleFile[] = [], names = new Set<string>();
            let checkout: { pocId: string; baseRevision: number } | undefined;
            const stop = (reason: unknown) => { if (!stopped) { stopped = true; zip.close(); reject(reason); } };
            zip.on("error", stop);
            zip.on("entry", entry => {
                try {
                    if (++count > MAX_FILES + 200) fail("VALIDATION_ERROR", "Archive contains too many entries");
                    const isDirectory = entry.fileName.endsWith("/");
                    const path = safePath(isDirectory ? entry.fileName.slice(0, -1) : entry.fileName);
                    if (names.has(path.toLowerCase())) fail("VALIDATION_ERROR", "Duplicate or case-colliding archive paths");
                    names.add(path.toLowerCase());
                    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
                    if (mode && mode !== 0x8000 && mode !== 0x4000 || entry.generalPurposeBitFlag & 1 || ![0, 8].includes(entry.compressionMethod)) fail("VALIDATION_ERROR", "Links, encrypted files and special archive entries are unsupported");
                    if (isDirectory) { zip.readEntry(); return; }
                    total += entry.uncompressedSize;
                    if (total > MAX_EXPANDED || entry.uncompressedSize > MAX_ARCHIVE || files.length >= MAX_FILES) fail("VALIDATION_ERROR", "Expanded archive exceeds its file or size limit");
                    zip.openReadStream(entry, (readError, stream) => {
                        if (readError || !stream) return stop(readError ?? new Error("Cannot read ZIP entry"));
                        const chunks: Buffer[] = []; let size = 0;
                        stream.on("data", (chunk: Buffer) => { size += chunk.length; if (size > entry.uncompressedSize || size > MAX_ARCHIVE) { stream.destroy(); stop(new Error("Invalid expanded file size")); } else chunks.push(chunk); });
                        stream.on("error", stop);
                        stream.on("end", () => {
                            if (stopped) return;
                            try {
                                const content = Buffer.concat(chunks);
                                if (path === CHECKOUT_FILE) {
                                    if (size > 4096) fail("VALIDATION_ERROR", "Invalid checkout metadata");
                                    const value = JSON.parse(content.toString("utf8"));
                                    if (typeof value.pocId !== "string" || !Number.isSafeInteger(value.baseRevision) || value.baseRevision < 1) fail("VALIDATION_ERROR", "Invalid checkout metadata");
                                    checkout = { pocId: value.pocId, baseRevision: value.baseRevision };
                                } else files.push({ path, bytes: content, sha256: digest(content) });
                                zip.readEntry();
                            } catch (reason) { stop(reason); }
                        });
                    });
                } catch (reason) { stop(reason); }
            });
            zip.on("end", () => {
                if (stopped) return;
                const fileNames = new Set(files.map(file => file.path.toLowerCase()));
                for (const file of files) {
                    const parts = file.path.toLowerCase().split("/");
                    for (let i = 1; i < parts.length; i++) if (fileNames.has(parts.slice(0, i).join("/"))) return stop(new Error("A file cannot also be a directory"));
                }
                resolve({ files: files.sort((a, b) => a.path.localeCompare(b.path)), checkout });
            });
            zip.readEntry();
        });
    });
}

export async function pack(files: { path: string; bytes: Buffer }[]): Promise<Buffer> {
    const zip = new yazl.ZipFile();
    const result = new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        zip.outputStream.on("data", chunk => chunks.push(chunk));
        zip.outputStream.on("error", reject);
        zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    });
    for (const file of files) zip.addBuffer(file.bytes, safePath(file.path), { mtime: new Date("2000-01-01T00:00:00Z"), mode: 0o100644 });
    zip.end();
    return result;
}
