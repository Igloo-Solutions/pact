import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { getVersion } from "@/modules/pocs/service";
import { previewToken } from "@/modules/pocs/preview";
import { previewAssetUrl } from "@/modules/pocs/preview-origin";
import { safePath } from "@/modules/pocs/archive";
import { fail } from "@/modules/db";
import { outsideProxy } from "@/lib/route-policy";
export const runtime = "nodejs";
async function handlePost(request: Request, { params }: { params: Promise<{ id: string; revision: string }> }) {
    try {
        const actor = await transferActor(request, true), { id, revision } = await params;
        const { version } = await getVersion(actor, id, Number(revision));
        if (!version.entrypoint) fail("VALIDATION_ERROR", "This version has no HTML preview");
        // A wiki embed may open one page of a multi-page POC instead of its entrypoint.
        const page = new URL(request.url).searchParams.get("page"), start = page ? safePath(page) : version.entrypoint;
        if (page && (!/\.html?$/i.test(start) || !version.manifest.some(file => file.path === start))) fail("VALIDATION_ERROR", "That page is not an HTML file in this POC version");
        const token = previewToken(actor, id, version.revision);
        return Response.json({ url: previewAssetUrl(token, start) }, { headers: privateHeaders });
    } catch (error) { return transferError(error); }
}

export const POST = outsideProxy(handlePost);
