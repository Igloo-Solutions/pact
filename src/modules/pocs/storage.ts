import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { mkdir, readFile, writeFile, opendir, stat } from "node:fs/promises";
import path from "node:path";
import { digest, MAX_ARCHIVE } from "./archive";
import { boundedSetting } from "../runtime-config";

let cachedRemote: { identity: string; bucket: string; client: S3Client } | undefined;

/** A failed batch waits for its active transfers before returning to its caller. */
export async function transferFiles<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0, failed = false, failure: unknown;
    const workers = Math.min(items.length, boundedSetting(process.env.POC_TRANSFER_CONCURRENCY, 4, 16));
    await Promise.all(Array.from({ length: workers }, async () => {
        while (!failed && cursor < items.length) {
            const index = cursor++;
            try { results[index] = await run(items[index]); }
            catch (error) { failed = true; failure ??= error; }
        }
    }));
    if (failed) throw failure;
    return results;
}

function key(sha256: string) {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid object identity");
    return `poc-files/${sha256.slice(0, 2)}/${sha256}`;
}
function localRoot() {
    if (process.env.POC_STORAGE_DRIVER !== "local") return null;
    const database = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV === "production" && process.env.POC_ALLOW_LOCAL_PREVIEW !== "true" || !["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("Local POC storage requires an isolated local database");
    if (!process.env.POC_LOCAL_STORAGE_DIR || !path.isAbsolute(process.env.POC_LOCAL_STORAGE_DIR)) throw new Error("Set an absolute POC_LOCAL_STORAGE_DIR outside the repository");
    const root = path.resolve(process.env.POC_LOCAL_STORAGE_DIR), relative = path.relative(process.cwd(), root);
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) throw new Error("POC files must stay outside the source repository");
    return root;
}
function remote() {
    if (process.env.POC_STORAGE_DRIVER !== "r2" || !process.env.R2_ENDPOINT || !process.env.R2_BUCKET || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) throw new Error("POC R2 storage is not configured");
    const endpoint = new URL(process.env.R2_ENDPOINT);
    if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".r2.cloudflarestorage.com")) throw new Error("Use the Cloudflare R2 HTTPS S3 endpoint");
    const identity = JSON.stringify([endpoint.toString(), process.env.R2_BUCKET, process.env.R2_ACCESS_KEY_ID, process.env.R2_SECRET_ACCESS_KEY]);
    if (!cachedRemote || cachedRemote.identity !== identity) {
        cachedRemote?.client.destroy();
        cachedRemote = { identity, bucket: process.env.R2_BUCKET, client: new S3Client({ region: "auto", endpoint: endpoint.toString(), credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY }, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" }) };
    }
    return cachedRemote;
}
export function storageReady() {
    try { if (!localRoot()) remote(); return true; } catch { return false; }
}
export async function putFile(sha256: string, bytes: Buffer, maxBytes = MAX_ARCHIVE) {
    const objectKey = key(sha256);
    if (bytes.length > maxBytes || digest(bytes) !== sha256) throw new Error("File checksum mismatch");
    const root = localRoot();
    if (root) {
        const target = path.join(root, objectKey); await mkdir(path.dirname(target), { recursive: true });
        try { await writeFile(target, bytes, { flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (digest(await readFile(target)) !== sha256) throw new Error("Stored file checksum mismatch", { cause: error }); }
    } else {
        const { bucket, client } = remote();
        try { await client.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: bytes, ContentType: "application/octet-stream", IfNoneMatch: "*" })); }
        catch (error) { if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw error; }
    }
}
export async function getFile(sha256: string, maxBytes = MAX_ARCHIVE): Promise<Buffer> {
    const objectKey = key(sha256), root = localRoot(); let bytes: Buffer;
    if (root) bytes = await readFile(path.join(root, objectKey));
    else {
        const { bucket, client } = remote();
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
        if (!result.Body || (result.ContentLength ?? 0) > maxBytes) {
            (result.Body as { destroy?: () => void } | undefined)?.destroy?.();
            throw new Error("Invalid object size");
        }
        bytes = Buffer.from(await result.Body.transformToByteArray());
    }
    if (bytes.length > maxBytes || digest(bytes) !== sha256) throw new Error("Stored file checksum mismatch");
    return bytes;
}

/** Read-only inventory; malformed names and symlinks are never followed. */
export async function* storedObjects(): AsyncGenerator<{ sha256: string; bytes: number; modified: Date | undefined }> {
    const root = localRoot();
    if (root) {
        let prefixes;
        try { prefixes = await opendir(path.join(root, "poc-files")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
        for await (const prefix of prefixes) {
            if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue;
            for await (const file of await opendir(path.join(root, "poc-files", prefix.name))) {
                if (!file.isFile() || !/^[a-f0-9]{64}$/.test(file.name) || !file.name.startsWith(prefix.name)) continue;
                const info = await stat(path.join(root, "poc-files", prefix.name, file.name));
                yield { sha256: file.name, bytes: info.size, modified: info.mtime };
            }
        }
    } else {
        const { bucket, client } = remote();
        let token: string | undefined;
        do {
            const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "poc-files/", MaxKeys: 1000, ContinuationToken: token }));
            for (const object of page.Contents ?? []) {
                const match = /^poc-files\/([a-f0-9]{2})\/([a-f0-9]{64})$/.exec(object.Key ?? "");
                if (match && match[2].startsWith(match[1])) yield { sha256: match[2], bytes: object.Size ?? 0, modified: object.LastModified };
            }
            if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === token)) throw new Error("Storage inventory pagination did not advance");
            token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
    }
}
