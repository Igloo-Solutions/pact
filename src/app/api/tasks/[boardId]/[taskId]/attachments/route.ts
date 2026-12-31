import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { attach } from "@/modules/tasks/attachments";
import { attachmentType, attachmentLimit, attachmentLimitMessage } from "@/modules/tasks/attachment-policy";
import { outsideProxy } from "@/lib/route-policy";

export const runtime = "nodejs";

/** Attach a file to a task, or to one of its comments with `?commentId=`. Raw body, the file's own
 *  Content-Type, `X-File-Name` and an `Idempotency-Key`; the same contract shape as a POC check-in. */
async function handlePost(request: Request, { params }: { params: Promise<{ boardId: string; taskId: string }> }) {
    try {
        const actor = await transferActor(request, true), { boardId, taskId } = await params;
        const name = request.headers.get("x-file-name") ?? "";
        let decodedName = name; try { decodedName = decodeURIComponent(name); } catch { /* keep as sent */ }
        const contentType = attachmentType(request.headers.get("content-type") ?? "", decodedName);
        if (!contentType || contentType.startsWith("multipart/")) return new Response("Send the raw file bytes with the file's own Content-Type; multipart is not accepted", { status: 415, headers: privateHeaders });
        const maxBytes = attachmentLimit(contentType), tooLarge = () => new Response(attachmentLimitMessage(contentType), { status: 413, headers: privateHeaders });
        if (Number(request.headers.get("content-length")) > maxBytes) return tooLarge();
        const reader = request.body?.getReader(); if (!reader) return new Response("File required", { status: 400, headers: privateHeaders });
        let size = 0; const chunks: Uint8Array[] = [];
        while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > maxBytes) { await reader.cancel(); return tooLarge(); } chunks.push(chunk.value); }
        const declared = request.headers.get("content-length");
        if (declared !== null && size !== Number(declared)) return new Response(`Upload incomplete: received ${size} of ${declared} bytes; nothing was stored.`, { status: 400, headers: privateHeaders });
        const url = new URL(request.url);
        const result = await attach(actor, { boardId, taskId, commentId: url.searchParams.get("commentId"), name: decodedName, contentType, bytes: Buffer.concat(chunks), idempotencyKey: request.headers.get("idempotency-key") ?? "" });
        return Response.json({ data: result }, { headers: privateHeaders });
    } catch (error) { return transferError(error); }
}

export const POST = outsideProxy(handlePost);
