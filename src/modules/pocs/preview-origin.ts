import { publicOrigin } from "@/lib/env";

/** A prototype gets real browser storage only on an origin of its own. With POC_PREVIEW_ORIGIN
 *  set, previews are served from that hostname unsandboxed; its scripts can reach nothing of
 *  PACT's, because PACT's session cookie is host-only and that hostname serves preview files
 *  alone. Without it, previews stay on PACT's origin inside a sandbox, where storage is refused. */
export function previewOrigin(): string | null {
    const value = process.env.POC_PREVIEW_ORIGIN?.trim().replace(/\/+$/, "");
    if (!value) return null;
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
        throw new Error("POC_PREVIEW_ORIGIN must be an HTTPS origin, or loopback HTTP for local checks");
    }
    if (url.origin === new URL(publicOrigin()).origin) throw new Error("POC_PREVIEW_ORIGIN must differ from WIKI_PUBLIC_ORIGIN");
    return url.origin;
}

export const isPreviewHost = (host: string | null) => {
    const origin = previewOrigin();
    if (!origin || !host) return false;
    try { const preview = new URL(origin); return new URL(`${preview.protocol}//${host}`).host === preview.host; }
    catch { return false; }
};

/** Enable forwarding only behind an ingress that replaces client-supplied headers. */
export function requestHost(headers: Headers): string | null {
    const value = process.env.PACT_TRUST_PROXY_HEADERS === "true"
        ? headers.get("x-forwarded-host") ?? headers.get("host")
        : headers.get("host");
    if (!value || /[\s,/\\@?#]/.test(value)) return null;
    try { const parsed = new URL(`http://${value}`); return parsed.hostname ? value.toLowerCase() : null; }
    catch { return null; }
}

export function previewAssetUrl(token: string, path: string) {
    return `${previewOrigin() ?? ""}/api/poc-preview/${token}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** Content rules for a preview response. Same-origin previews keep the sandbox; a preview on its
 *  own origin drops it, so the prototype may use storage, while still reaching no network. */
export function previewCsp(assets: string, ownOrigin: boolean) {
    const rules = `default-src 'none'; script-src ${assets} 'unsafe-inline'; style-src ${assets} 'unsafe-inline'; img-src ${assets} data: blob:; font-src ${assets} data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
    return ownOrigin ? `${rules}; frame-ancestors ${publicOrigin()}` : `sandbox allow-scripts; ${rules}; frame-ancestors 'self'`;
}
