import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { checkin } from "@/modules/pocs/service";
import { MAX_ARCHIVE } from "@/modules/pocs/archive";
import { outsideProxy } from "@/lib/route-policy";
export const runtime = "nodejs";
async function handlePost(request: Request, { params }: { params: Promise<{ id: string }> }) {
    try {
        const actor = await transferActor(request, true), { id } = await params;
        if (request.headers.get("content-type")?.split(";")[0] !== "application/zip") return new Response("Upload a complete application/zip bundle", { status: 415, headers: privateHeaders });
        if (Number(request.headers.get("content-length")) > MAX_ARCHIVE) return new Response("ZIP exceeds 25 MiB", { status: 413, headers: privateHeaders });
        const reader = request.body?.getReader(); if (!reader) return new Response("ZIP required", { status: 400, headers: privateHeaders });
        let size = 0; const chunks: Uint8Array[] = [];
        while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length; if (size > MAX_ARCHIVE) { await reader.cancel(); return new Response("ZIP exceeds 25 MiB", { status: 413, headers: privateHeaders }); } chunks.push(chunk.value); }
        const declared = request.headers.get("content-length");
        if (declared !== null && size !== Number(declared)) return new Response(`Upload incomplete: received ${size} of ${declared} bytes. The upload was cut off in transit; nothing was stored.`, { status: 400, headers: privateHeaders });
        const url = new URL(request.url);
        const result = await checkin(actor, id, Buffer.concat(chunks), { baseRevision: url.searchParams.has("base") ? Number(url.searchParams.get("base")) : undefined, summary: url.searchParams.get("summary") ?? "", entrypoint: !url.searchParams.has("entrypoint") ? undefined : url.searchParams.get("entrypoint") || null, idempotencyKey: request.headers.get("idempotency-key") ?? "" });
        return Response.json({ data: result }, { headers: privateHeaders });
    } catch (error) { return transferError(error); }
}

export const POST = outsideProxy(handlePost);
