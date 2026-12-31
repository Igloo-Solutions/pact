import { privateHeaders } from "@/modules/pocs/http";
import { previewError } from "@/modules/pocs/preview-error";
import { getVersion } from "@/modules/pocs/service";
import { getFile } from "@/modules/pocs/storage";
import { safePath } from "@/modules/pocs/archive";
import { readPreviewToken } from "@/modules/pocs/preview";
import { isPreviewHost, previewCsp, previewOrigin, requestHost } from "@/modules/pocs/preview-origin";
import { rateLimit } from "@/modules/rate-limit";
import { fail } from "@/modules/db";
import { publicOrigin } from "@/lib/env";
export const runtime = "nodejs";
const types: Record<string, string> = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", txt: "text/plain" };
export async function GET(request: Request, { params }: { params: Promise<{ token: string; path: string[] }> }) {
    let path: string[] | undefined;
    try {
        const args = await params;
        path = args.path;
        // With a preview origin configured, prototypes are served only there, never beside PACT's pages.
        const host = requestHost(request.headers);
        const ownOrigin = isPreviewHost(host);
        // A service worker would outlive this prototype and answer for every later one on the same address.
        if (request.headers.get("service-worker") === "script") fail("NOT_FOUND", "Prototypes cannot install a service worker");
        if (previewOrigin() && !ownOrigin) fail("NOT_FOUND", "Open this preview from the preview address");
        const claim = readPreviewToken(args.token), name = safePath(args.path.join("/"));
        await rateLimit(claim.actor,"preview");
        const { version } = await getVersion(claim.actor, claim.pocId, claim.revision);
        const file = version.manifest.find(item => item.path === name); if (!file) fail("NOT_FOUND", "POC file not found");
        const bytes = await getFile(file.sha256), type = types[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";
        const assets = ownOrigin ? "'self'" : `${publicOrigin()}/api/poc-preview/${args.token}/`;
        return new Response(new Uint8Array(bytes), { headers: { ...privateHeaders, "Content-Type": type, "Access-Control-Allow-Origin": "*", "Content-Security-Policy": previewCsp(assets, ownOrigin), ...(type === "application/octet-stream" ? { "Content-Disposition": "attachment" } : {}) } });
    } catch (error) { return previewError(request, error, path); }
}
