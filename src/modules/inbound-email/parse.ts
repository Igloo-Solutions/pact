import { createHash } from "node:crypto";
import PostalMime from "postal-mime";
import sanitizeHtml from "sanitize-html";

/** What PACT keeps of one email, whichever transport handed it over. A transport's only job is to
 *  produce the raw RFC 822 bytes (or, for a provider that parses mail itself, this shape); routing,
 *  deduplication and task creation read nothing else. */
export type ParsedAttachment = { name: string | null; contentType: string; bytes: Buffer; inline: boolean };
export type ParsedEmail = {
    /** Deduplication identity: the normalized Message-ID, or `sha256:<hash of the raw message>` without one. */
    messageKey: string;
    messageId: string | null;
    /** Normalized Message-IDs this one answers, nearest first: In-Reply-To, then References from the end. */
    referenceKeys: string[];
    subject: string;
    from: { name: string; address: string } | null;
    /** Where the sender asked for answers to go, when that is not the From address. A website form often sends as the mailbox itself and names the visitor here. */
    replyTo: string | null;
    to: string[];
    cc: string[];
    sentAt: string | null;
    text: string;
    textSource: "plain" | "html" | "none";
    attachments: ParsedAttachment[];
    /** Lowercase header name to its values, in the order received. Only for screening. */
    headers: Record<string, string[]>;
    returnPath: string | null;
    /** The receiving server's own verdict on the sender, when it wrote one: `spf=pass dkim=pass dmarc=pass`. */
    authentication: string | null;
};

const ADDRESS = /[A-Z0-9._%+'-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/gi;
/** An address as PACT stores and compares it: without characters PostgreSQL text refuses, trimmed, lowercase. */
export const normalizeAddress = (value: string) => cleanText(value).trim().toLowerCase();
export const extractAddresses = (value: string | undefined | null): string[] => [...new Set((value ?? "").match(ADDRESS)?.map(normalizeAddress) ?? [])];

/** A Message-ID as a key: no angle brackets or whitespace, lowercase, bounded. Message-IDs are
 *  case-sensitive on paper, but mail systems that rewrite case exist and two messages differing only
 *  by case do not. */
export function messageKeyOf(value: string | undefined | null): string | null {
    const match = (value ?? "").match(/<([^<>\s]+)>/) ?? (value ?? "").trim().match(/^(\S+@\S+)$/);
    const key = match?.[1]?.trim().toLowerCase();
    if (!key) return null;
    return key.length <= 400 ? key : `sha256:${createHash("sha256").update(key).digest("hex")}`;
}
/** The Message-IDs a header names, as keys. They are stored as JSON and compared as text, so a NUL or an
 *  unpaired surrogate in one is removed first rather than failing the message. */
const referenceList = (value: string | undefined | null) => [...cleanText(value ?? "").matchAll(/<([^<>\s]+)>/g)].map(match => messageKeyOf(`<${match[1]}>`)).filter((key): key is string => !!key);

/** Text that PostgreSQL JSON and the browser can both hold: no NUL, no unpaired surrogates, no control
 *  characters other than tab and newline. */
export function cleanText(value: string): string {
    let result = "";
    for (const character of value.replace(/\r\n?/g, "\n").toWellFormed()) {
        const code = character.codePointAt(0)!;
        if (code === 9 || code === 10 || code >= 32 && code !== 127 && code !== 0x200B && code !== 0xFEFF) result += character;
    }
    return result;
}
const tidy = (value: string) => cleanText(value).split("\n").map(line => line.replace(/[ \t\u00A0]+$/g, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();

const BLOCK_TAGS = ["p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "hr", "table", "ul", "ol", "section", "article", "header", "footer"];
/** An HTML-only message as readable text. Markup is discarded, never rendered: block elements become
 *  line breaks, a link keeps its address when its text does not already show it, and scripts, styles
 *  and head content contribute nothing. */
export function htmlToText(html: string): string {
    const marked = sanitizeHtml(html, {
        allowedTags: [...BLOCK_TAGS, "a"],
        allowedAttributes: { a: ["href"] },
        allowedSchemes: ["http", "https", "mailto"],
        nonTextTags: ["style", "script", "textarea", "option", "noscript", "head", "title", "svg", "template"],
    });
    const text = marked
        .replace(/\s*\n\s*/g, " ")
        .replace(/<a\s+href="([^"]*)"\s*>([\s\S]*?)<\/a>/gi, (_match, href: string, label: string) => {
            const shown = label.replace(/<[^>]+>/g, "").trim(), target = href.replace(/^mailto:/i, "");
            return !target || shown.includes(target) || target.includes(shown) && shown.length > 8 ? shown || target : `${shown} (${target})`;
        })
        .replace(/<li\b[^>]*>/gi, "\n- ")
        .replace(/<br\b[^>]*>/gi, "\n")
        .replace(/<\/?(?:p|div|tr|h[1-6]|blockquote|pre|hr|table|ul|ol|section|article|header|footer)\b[^>]*>/gi, "\n\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
        .replace(/[ \t\u00A0]{2,}/g, " ")
        .replace(/\n /g, "\n");
    return tidy(text);
}

/** The reply a person wrote, without the conversation their mail client quoted beneath it. Conservative:
 *  only a trailing block of quoted lines and the attribution line directly above it are dropped, and a
 *  message that would be left empty is kept whole. */
export function stripQuotedReply(text: string): string {
    const lines = text.split("\n");
    let end = lines.length;
    while (end > 0 && (/^\s*>/.test(lines[end - 1]) || !lines[end - 1].trim())) end--;
    if (end === lines.length || !lines.slice(end).some(line => /^\s*>/.test(line))) return text;
    while (end > 0 && !lines[end - 1].trim()) end--;
    // "On <date>, <person> wrote:" may wrap over two lines.
    for (let span = 1; span <= 3 && end - span >= 0; span++) {
        if (/^(?:On\b.{0,400}\bwrote:|-{2,}\s*Original Message\s*-{2,}|From:.{0,400})$/is.test(lines.slice(end - span, end).join(" ").trim())) { end -= span; break; }
    }
    const kept = lines.slice(0, end).join("\n").trim();
    return kept || text;
}

function authenticationSummary(values: string[] | undefined): string | null {
    // The receiving server prepends its own header, so the first one is the one it wrote.
    const header = values?.[0];
    if (!header) return null;
    const parts = ["spf", "dkim", "dmarc"].flatMap(method => {
        const match = header.match(new RegExp(`\\b${method}=([a-z]+)`, "i"));
        return match ? [`${method}=${match[1].toLowerCase()}`] : [];
    });
    return parts.length ? parts.join(" ") : null;
}

export const PARSE_LIMITS = { maxNestingDepth: 32, maxHeadersSize: 512 * 1024, maxPartCount: 500, maxRfc822NestingDepth: 3 };

export async function parseEmail(raw: Uint8Array): Promise<ParsedEmail> {
    const email = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer", ...PARSE_LIMITS });
    const headers: Record<string, string[]> = {};
    for (const header of email.headers) (headers[header.key.toLowerCase()] ??= []).push(cleanText(header.value).slice(0, 4000));
    const messageId = email.messageId ? cleanText(email.messageId).trim().slice(0, 998) : null;
    const messageKey = messageKeyOf(messageId) ?? `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    const referenceKeys = [...new Set([...referenceList(email.inReplyTo), ...referenceList(email.references).reverse()])].filter(key => key !== messageKey).slice(0, 50);
    const sender = email.from && "address" in email.from && email.from.address && normalizeAddress(email.from.address) ? email.from : undefined;
    const addresses = (list: typeof email.to) => [...new Set((list ?? []).flatMap(entry => entry.group ? entry.group.map(member => member.address) : [entry.address]).filter((address): address is string => !!address).map(normalizeAddress).filter(address => !!address))];
    const plain = email.text ? tidy(email.text) : "";
    const converted = !plain && email.html ? htmlToText(email.html) : "";
    const sent = email.date ? new Date(email.date) : null;
    return {
        messageKey, messageId, referenceKeys,
        subject: tidy(email.subject ?? "").replace(/\s+/g, " ").slice(0, 998),
        from: sender ? { name: tidy(sender.name ?? "").replace(/\s+/g, " ").slice(0, 200), address: normalizeAddress(sender.address).slice(0, 320) } : null,
        replyTo: addresses(email.replyTo).find(address => address !== (sender ? normalizeAddress(sender.address) : "")) ?? null,
        to: addresses(email.to), cc: addresses(email.cc),
        sentAt: sent && !Number.isNaN(sent.getTime()) ? sent.toISOString() : null,
        text: plain || converted, textSource: plain ? "plain" : converted ? "html" : "none",
        attachments: email.attachments.map(attachment => ({
            name: attachment.filename ? cleanText(attachment.filename).replace(/\s+/g, " ").trim().slice(0, 200) || null : null,
            contentType: cleanText(String(attachment.mimeType || "application/octet-stream")).toLowerCase(),
            bytes: typeof attachment.content === "string" ? Buffer.from(attachment.content, attachment.encoding === "base64" ? "base64" : "utf8") : Buffer.from(attachment.content as ArrayBuffer),
            inline: !!attachment.related && attachment.disposition !== "attachment",
        })),
        headers,
        returnPath: headers["return-path"]?.[0]?.trim() ?? null,
        authentication: authenticationSummary(headers["authentication-results"]),
    };
}

/** Who the message was first addressed to. A header written by the receiving mail system wins, in the
 *  order the instance lists them, because an alias routed into a shared mailbox keeps its own address
 *  only there. Without one, the first To or Cc address that the instance routes is used, then the
 *  first To address. */
export function originalRecipient(email: Pick<ParsedEmail, "headers" | "to" | "cc">, headerNames: string[], routed: (address: string) => boolean): { address: string | null; source: string } {
    for (const name of headerNames) {
        const address = extractAddresses(email.headers[name.toLowerCase()]?.join(","))[0];
        if (address) return { address, source: name };
    }
    const visible = [...email.to.map(address => ({ address, source: "To" })), ...email.cc.map(address => ({ address, source: "Cc" }))];
    return visible.find(entry => routed(entry.address)) ?? visible[0] ?? { address: null, source: "none" };
}
