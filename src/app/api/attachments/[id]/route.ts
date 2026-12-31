import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { openAttachment, removeAttachment } from "@/modules/tasks/attachments";
import { outsideProxy } from "@/lib/route-policy";

export const runtime = "nodejs";

/** Download an attachment. The caller's access to the task's board is rechecked on every read. Files are
 *  served as downloads except images, which render inline in the task; nothing executes in the page. */
async function handleGet(request: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const actor = await transferActor(request), { id } = await params;
        const { attachment, bytes } = await openAttachment(actor, id);
        const inline = attachment.contentType.startsWith("image/") && attachment.contentType !== "image/svg+xml";
        const safeName = attachment.name.replace(/["\r\n]/g, "_");
        return new Response(new Uint8Array(bytes), { headers: { ...privateHeaders, "Content-Type": inline ? attachment.contentType : "application/octet-stream", "Content-Length": String(bytes.length),
            "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
            "Content-Security-Policy": "default-src 'none'; sandbox" } });
    } catch (error) { return transferError(error); }
}

/** Remove an attachment: the uploader, or an administrator in the browser with an `X-Removal-Reason`
 *  (URL-encoded). Repeating the call returns the same removal. The file is no longer listed or served. */
async function handleDelete(request: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const actor = await transferActor(request, true), { id } = await params;
        const header = request.headers.get("x-removal-reason");
        let reason = header ?? undefined; if (header !== null) try { reason = decodeURIComponent(header); } catch { /* keep as sent */ }
        return Response.json({ data: await removeAttachment(actor, { attachmentId: id, ...(reason ? { reason } : {}) }) }, { headers: privateHeaders });
    } catch (error) { return transferError(error); }
}

export const GET = outsideProxy(handleGet);
export const DELETE = outsideProxy(handleDelete);
