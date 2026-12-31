export function slugFromTitle(title: string, prefix = ""): string {
    const base = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80);
    const slug = base || "untitled-source";
    return prefix ? `${prefix}-${slug}` : slug;
}

export function titleFromMarkdown(body: string, fallback: string): string {
    const heading = body.match(/^#\s+(.+)$/m);
    return heading ? heading[1].replace(/\*\*/g, "").trim() : fallback;
}
