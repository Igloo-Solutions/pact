import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { download } from "@/modules/pocs/service";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: { params: Promise<{ id: string; revision: string }> }) {
    try {
        const actor = await transferActor(request), { id, revision } = await params;
        const bytes = await download(actor, id, Number(revision));
        return new Response(new Uint8Array(bytes), { headers: { ...privateHeaders, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="poc-${id}-v${Number(revision)}.zip"`, "X-PACT-POC": id, "X-PACT-Revision": String(Number(revision)) } });
    } catch (error) { return transferError(error); }
}
