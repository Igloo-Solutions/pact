// A POC link alone on a line, pinned to a version, renders as an embedded preview:
//   [Acme prototype](/pocs?poc=<uuid>&version=3&page=pages/home.html)
// Anywhere else, or without a version, it stays an ordinary link to the POCs page.
export type PocEmbedRef = { label: string; pocId: string; version: number; page?: string };
export type MarkdownPart = { markdown: string } | { embed: PocEmbedRef };

const line = /^\s*\[([^\]\n]+)\]\((?:https?:\/\/[^/\s)]+)?\/pocs\?([^)\s]+)\)\s*$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function pocEmbed(text: string): PocEmbedRef | undefined {
    const match = line.exec(text); if (!match) return;
    const query = new URLSearchParams(match[2].replaceAll("&amp;", "&")), pocId = query.get("poc") ?? "", version = Number(query.get("version")), page = query.get("page") || undefined;
    if (!uuid.test(pocId) || !Number.isSafeInteger(version) || version < 1) return;
    return { label: match[1], pocId: pocId.toLowerCase(), version, page };
}

export function splitPocEmbeds(markdown: string): MarkdownPart[] {
    const parts: MarkdownPart[] = []; let text: string[] = [], fence = "";
    const flush = () => { if (text.some(item => item.trim())) parts.push({ markdown: text.join("\n") }); text = []; };
    for (const item of markdown.split("\n")) {
        const mark = /^\s*(```+|~~~+)/.exec(item)?.[1];
        if (mark && (!fence || mark.startsWith(fence))) fence = fence ? "" : mark;
        const embed = fence || mark ? undefined : pocEmbed(item);
        if (embed) { flush(); parts.push({ embed }); } else text.push(item);
    }
    flush(); return parts;
}
