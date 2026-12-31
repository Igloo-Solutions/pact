import { afterEach, expect, it, vi } from "vitest";
import { transferFiles } from "./storage";
import { putFile, getFile } from "./storage";
import { digest } from "./archive";

const remote = vi.hoisted(() => ({ clients: 0, send: vi.fn(), destroy: vi.fn() }));
vi.mock("@aws-sdk/client-s3", () => ({
    S3Client: class { constructor() { remote.clients++; } send = remote.send; destroy = remote.destroy; },
    GetObjectCommand: class { constructor(public input: unknown) {} },
    PutObjectCommand: class { constructor(public input: unknown) {} },
    ListObjectsV2Command: class { constructor(public input: unknown) {} },
}));

afterEach(() => vi.unstubAllEnvs());

it("bounds simultaneous transfers while preserving manifest order", async () => {
    vi.stubEnv("POC_TRANSFER_CONCURRENCY", "3");
    let active = 0, peak = 0;
    const result = await transferFiles(Array.from({ length: 12 }, (_, i) => i), async index => {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, (12 - index) * 2));
        active--;
        return index * 2;
    });
    expect(peak).toBe(3);
    expect(active).toBe(0);
    expect(result).toEqual(Array.from({ length: 12 }, (_, i) => i * 2));
});

it("stops scheduling after failure and drains active transfers before rejecting", async () => {
    vi.stubEnv("POC_TRANSFER_CONCURRENCY", "2");
    const started: number[] = [];
    let drained = false;
    await expect(transferFiles([0, 1, 2, 3], async index => {
        started.push(index);
        if (index === 0) throw new Error("Storage unavailable");
        await new Promise(resolve => setTimeout(resolve, 10));
        drained = true;
    })).rejects.toThrow("Storage unavailable");
    expect(started).toEqual([0, 1]);
    expect(drained).toBe(true);
});

it("reuses the remote client across immutable writes and checksum-verified reads", async () => {
    vi.stubEnv("POC_STORAGE_DRIVER", "r2");
    vi.stubEnv("R2_ENDPOINT", "https://synthetic.r2.cloudflarestorage.com");
    vi.stubEnv("R2_BUCKET", "synthetic");
    vi.stubEnv("R2_ACCESS_KEY_ID", "synthetic-id");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "synthetic-secret");
    const bytes = Buffer.from("Synthetic storage bytes"), sha = digest(bytes);
    remote.send.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockResolvedValueOnce({ Body: { transformToByteArray: async () => bytes }, ContentLength: bytes.length });
    await putFile(sha, bytes);
    await putFile(sha, bytes);
    expect(await getFile(sha)).toEqual(bytes);
    expect(remote.clients).toBe(1);
    expect(remote.destroy).not.toHaveBeenCalled();
    expect(remote.send).toHaveBeenCalledTimes(3);
});

it("allows a caller's larger attachment limit on remote storage but preserves the default POC cap", async () => {
    vi.stubEnv("POC_STORAGE_DRIVER", "r2");
    vi.stubEnv("R2_ENDPOINT", "https://synthetic.r2.cloudflarestorage.com");
    vi.stubEnv("R2_BUCKET", "synthetic");
    vi.stubEnv("R2_ACCESS_KEY_ID", "synthetic-id");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "synthetic-secret");
    const bytes = Buffer.alloc(50 * 1024 * 1024), sha = digest(bytes), destroy = vi.fn();
    remote.send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Body: { transformToByteArray: async () => bytes }, ContentLength: bytes.length });
    await putFile(sha, bytes, bytes.length);
    expect((await getFile(sha, bytes.length)).equals(bytes)).toBe(true);
    remote.send.mockResolvedValueOnce({ Body: { destroy }, ContentLength: bytes.length });
    await expect(getFile(sha)).rejects.toThrow("Invalid object size");
    expect(destroy).toHaveBeenCalled();
});
