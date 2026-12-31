import type { ChangeFinding } from "./document-changes";

export type MetadataFinding = ChangeFinding & { key: string; location: "title" | "body"; line?: number; excerpt: string };
const version = /\b(?:v\s*\d+(?:\.\d+)*|version\s*:?\s*\d+(?:\.\d+)*)\b/i;
const months = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const date = new RegExp(`\\b(?:(?:19|20)\\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\\d|3[01])|(?:0?[1-9]|[12]\\d|3[01])[-/.](?:0?[1-9]|[12]\\d|3[01])[-/.](?:\\d{2}|(?:19|20)\\d{2})|${months}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?|\\d{1,2}(?:st|nd|rd|th)?\\s+${months}\\.?(?:\\s+(?:19|20)\\d{2})?|${months}\\.?\\s+(?:19|20)\\d{2})\\b`, "i");

/** Editorial advice only. Scan the entire result and preserve every character of it. */
export function inspectDocumentMetadata(title: string | undefined, body: string): MetadataFinding[] {
    const findings: MetadataFinding[] = [];
    let total = 0;
    const warn = (code: string, message: string, location: "title" | "body", excerpt: string, line?: number) => {
        total++;
        if (findings.length < 100) findings.push({ code, key: `${code}${line ? `:${line}` : ""}`, blocking: false, location,
            ...(line ? { line } : {}), excerpt: excerpt.slice(0, 240), message: `Advisory: ${message} Review whether this metadata belongs in the document; keep intentional legal versions and effective dates.` });
    };
    if (title) {
        if (version.test(title)) warn("document-title-version", "The title contains a version label.", "title", title);
        if (/\bwith\s+patches\b/i.test(title)) warn("document-title-patches", 'The title contains "with patches".', "title", title);
        if (date.test(title)) warn("document-title-date", "The title contains a date.", "title", title);
    }
    body.split("\n").forEach((raw, index) => {
        const line = index + 1;
        const text = raw.trim().replace(/^#{1,6}\s+/, "").replace(/\s+#+$/, "").replace(/^(\*\*|__)(.*?)\1\s*$/, "$2").trim();
        const heading = /^#{1,6}\s+/.test(raw.trim()) || /^(\*\*|__).+\1\s*$/.test(raw.trim());
        if (/^version\s*:?\s*\d+(?:\.\d+)*\b/i.test(text)) warn("document-body-version", `Body line ${line} starts with a version label.`, "body", raw, line);
        if (/^(?:changelog|history)\b/i.test(text) && (heading || /^(?:changelog|history)(?:\s*[:.]|\s*$)/i.test(text))
            || /^consolidated from\b/i.test(text)
            || /^(?:what changed in version|notice of changes in version)\b/i.test(text))
            warn("document-body-history", `Body line ${line} looks like a change-history heading.`, "body", raw, line);
        if (/^(?:changed|new)\./i.test(text.replace(/^(?:[-*+]\s+)?(?:\*\*|__)?/, "")))
            warn("document-body-change-marker", `Body line ${line} starts with a change marker.`, "body", raw, line);
    });
    if (total > 100) {
        findings.pop();
        findings.push({ code: "document-metadata-more", key: "document-metadata-more", blocking: false, location: "body", excerpt: "",
            message: `Advisory: ${total - 99} additional metadata findings are omitted. Review the complete resulting document. These warnings do not prevent submission.` });
    }
    return findings;
}
