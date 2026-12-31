import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/tasks/[boardId]/[taskId]/attachments/route";
import { DELETE } from "@/app/api/attachments/[id]/route";
import { transferActor } from "@/modules/pocs/http";
import { attach, removeAttachment } from "./attachments";
import { MAX_ZIP_ATTACHMENT, MAX_FILE_ATTACHMENT } from "./attachment-policy";

vi.mock("@/modules/pocs/http", () => ({ transferActor: vi.fn(async () => ({ userId: "1" })), privateHeaders: {}, transferError: vi.fn(() => new Response("unexpected", { status: 500 })) }));
vi.mock("./attachments", () => ({ attach: vi.fn(async () => ({ id: "attachment" })), openAttachment: vi.fn(), removeAttachment: vi.fn(async () => ({ id: "attachment", removed: true })) }));
beforeEach(() => vi.clearAllMocks());
const params = { params: Promise.resolve({ boardId: "board", taskId: "task" }) };
function request(bytes: number, type = "application/zip", declared?: number) {
    let remaining = bytes;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (!remaining) { controller.close(); return; } const size = Math.min(remaining, 1024 * 1024); remaining -= size; controller.enqueue(new Uint8Array(size)); } });
    return new Request("https://pact.example/api/tasks/board/task/attachments?commentId=comment", { method: "POST", body: stream, duplex: "half", headers: { "Content-Type": type, "X-File-Name": "bundle.ZIP", "Idempotency-Key": "fixture", ...(declared === undefined ? {} : { "Content-Length": String(declared) }) } } as RequestInit);
}
it("accepts a 50 MiB ZIP stream with no Content-Length and passes its comment target", async () => {
    const response = await POST(request(MAX_ZIP_ATTACHMENT, "application/octet-stream"), params);
    expect(response.status).toBe(200);
    expect(attach).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ contentType: "application/zip", commentId: "comment", bytes: expect.any(Buffer) }));
    expect(vi.mocked(attach).mock.calls[0][1].bytes.length).toBe(MAX_ZIP_ATTACHMENT);
});
it("rejects ZIPs over 50 MiB whether or not their length is declared", async () => {
    for (const declared of [undefined, MAX_ZIP_ATTACHMENT + 1]) {
        const response = await POST(request(MAX_ZIP_ATTACHMENT + 1, "application/x-zip-compressed", declared), params);
        expect(response.status).toBe(413); expect(await response.text()).toContain("50 MiB");
    }
    expect(attach).not.toHaveBeenCalled();
});
it("retains the 10 MiB cap for other types and rejects incomplete uploads", async () => {
    expect((await POST(request(MAX_FILE_ATTACHMENT + 1, "application/pdf"), params)).status).toBe(413);
    const incomplete = await POST(request(12, "application/zip", 13), params);
    expect(incomplete.status).toBe(400); expect(await incomplete.text()).toContain("Upload incomplete");
    expect(attach).not.toHaveBeenCalled();
});
it("removes an attachment as a checked write and passes a decoded moderation reason", async () => {
    const remove = (headers: Record<string, string> = {}) => DELETE(new Request("https://pact.example/api/attachments/attachment", { method: "DELETE", headers }), { params: Promise.resolve({ id: "attachment" }) });
    const own = await remove();
    expect(own.status).toBe(200); expect(await own.json()).toEqual({ data: { id: "attachment", removed: true } });
    expect(transferActor).toHaveBeenLastCalledWith(expect.any(Request), true);
    expect(removeAttachment).toHaveBeenLastCalledWith({ userId: "1" }, { attachmentId: "attachment" });
    await remove({ "X-Removal-Reason": encodeURIComponent("Private address, résumé") });
    expect(removeAttachment).toHaveBeenLastCalledWith({ userId: "1" }, { attachmentId: "attachment", reason: "Private address, résumé" });
    await remove({ "X-Removal-Reason": "100%" });
    expect(removeAttachment).toHaveBeenLastCalledWith({ userId: "1" }, { attachmentId: "attachment", reason: "100%" });
});
