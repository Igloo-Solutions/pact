/** Markdown stored in the database is rendered as prose on detail pages; list
 *  views, search results and agent excerpts need readable plain text instead of
 *  raw syntax. This is a deliberately small converter: it strips the syntax that
 *  appears in captured documents (headings, quotes, lists, tables, emphasis,
 *  links, code, HTML) and collapses whitespace. It never renders HTML. */
export function plainFromMarkdown(markdown?: string | null): string {
    if (!markdown) return "";
    return markdown
        .replace(/\r\n?/g, "\n")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<[^>\n]+>/g, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
        // Table separator rows such as |---|:---:| carry no text.
        .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm, "")
        // Remaining table pipes become sentence-like separators.
        .replace(/^\s*\|/gm, "")
        .replace(/\|\s*$/gm, "")
        .replace(/\s*\|\s*/g, " · ")
        .replace(/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/gm, "")
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")
        .replace(/^\s{0,3}>\s?/gm, "")
        .replace(/^\s{0,3}[-*+]\s+/gm, "")
        .replace(/^\s{0,3}\d+[.)]\s+/gm, "")
        .replace(/(\*\*|__)(.*?)\1/g, "$2")
        .replace(/(\*|_)(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, "$1")
        .replace(/\s+/g, " ")
        .trim();
}

/** A document usually opens with its own title. A page that already shows the title leaves that first line out. */
export function withoutOwnTitle(markdown: string, title: string): string {
    const first = /^\s*#\s+([^\n]+?)\s*#*\s*(?:\r?\n|$)/.exec(markdown);
    return first && plainFromMarkdown(first[1]).toLowerCase() === title.trim().toLowerCase() ? markdown.slice(first[0].length) : markdown;
}

/** Plain text clipped at a word boundary with an ellipsis. Used for cards.
 *  Captured documents usually open with their own title; pass it as `title` so a
 *  card that already shows the title spends its excerpt on what the document says. */
export function excerptFromMarkdown(markdown?: string | null, maxChars = 220, title?: string | null): string {
    // Headings read as run-on words once the lines are joined, so an excerpt keeps only what they introduce.
    let text = plainFromMarkdown(markdown?.replace(/^\s{0,3}#{1,6}\s+.*$/gm, " ")) || plainFromMarkdown(markdown);
    const heading = title?.trim();
    if (heading && text.toLowerCase().startsWith(heading.toLowerCase())) text = text.slice(heading.length).replace(/^[\s·:.–—-]+/, "");
    if (text.length <= maxChars) return text;
    const clipped = text.slice(0, maxChars);
    const lastSpace = clipped.lastIndexOf(" ");
    return `${clipped.slice(0, lastSpace > 0 ? lastSpace : maxChars).trimEnd()}…`;
}
