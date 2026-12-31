import { transferActor, transferError, privateHeaders } from "@/modules/pocs/http";
import { getVersion } from "@/modules/pocs/service";
import { getFile } from "@/modules/pocs/storage";
import { safePath } from "@/modules/pocs/archive";
import { fail } from "@/modules/db";
import { publicOrigin } from "@/lib/env";
export const runtime = "nodejs";
const types: Record<string, string> = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", txt: "text/plain" };
export async function GET(request: Request, { params }: { params: Promise<{ id: string; revision: string; path: string[] }> }) {
    try {
        const actor = await transferActor(request), args = await params, name = safePath(args.path.join("/"));
        const { version } = await getVersion(actor, args.id, Number(args.revision));
        const file = version.manifest.find(item => item.path === name); if (!file) fail("NOT_FOUND", "POC file not found");
        const bytes = await getFile(file.sha256), type = types[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
        // Behind a proxy request.url names the internal listener, so the rule is built from the public origin.
        const assets = `${publicOrigin()}/api/pocs/${args.id}/versions/${Number(args.revision)}/files/`;
        return new Response(new Uint8Array(bytes), { headers: { ...privateHeaders, "Content-Type": type, "Content-Security-Policy": `sandbox allow-scripts; default-src 'none'; script-src ${assets} 'unsafe-inline'; style-src ${assets} 'unsafe-inline'; img-src ${assets} data: blob:; font-src ${assets} data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`, ...(type === "application/octet-stream" ? { "Content-Disposition": "attachment" } : {}) } });
    } catch (error) { return transferError(error); }
}
