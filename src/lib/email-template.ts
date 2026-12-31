/** The one layout every PACT email uses: the instance's name at the top, what happened, the words
 *  that matter, one button to the place to act, and why the person got it with a link to change that.
 *  Table layout and inline styles, because that is what Gmail, Outlook and phone clients all render.
 *  Every value is escaped here, so callers pass plain text. */

export type EmailItem = { label: string; title: string; url: string; note?: string };
export type EmailContent = {
    siteName: string;
    /** Absolute origin of this instance, for the header link and the host shown in the footer. */
    origin: string;
    /** Shown in the inbox list after the subject; keep it to one sentence. */
    preview: string;
    /** Small line above the heading: a task key and board, or a decision key. */
    eyebrow?: string;
    heading: string;
    /** One or two sentences saying what happened, e.g. "Sam mentioned you in a comment." */
    intro: string;
    /** Quoted words someone wrote: a comment, a reason. Line breaks are kept. */
    quote?: { text: string; by?: string };
    /** Label and value pairs such as status or due date. */
    facts?: { label: string; value: string }[];
    items?: EmailItem[];
    button?: { label: string; url: string };
    /** Why this person got this email, finishing "You are getting this email because …". */
    reason: string;
    settingsUrl: string;
};

const BRAND = "#1c4e80";
const INK = "#1f2933";
const MUTED = "#5f6b7a";
const LINE = "#e3e7ec";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(value: string): string {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
const safeUrl = (url: string) => /^https?:\/\//i.test(url) ? escapeHtml(url) : "#";
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "P";
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

export function renderEmail(content: EmailContent): { html: string; text: string } {
    const host = content.origin.replace(/^https?:\/\//, "");
    const quote = content.quote ? { ...content.quote, text: clip(content.quote.text.trim(), 1200) } : undefined;
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(content.heading)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f8;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(content.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f8;"><tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
<tr><td style="padding:0 4px 16px;font-family:${FONT};">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="width:32px;height:32px;background:${BRAND};border-radius:8px;color:#ffffff;font:700 13px/32px ${FONT};text-align:center;">${escapeHtml(initials(content.siteName))}</td>
<td style="padding-left:10px;font:600 15px ${FONT};color:${INK};"><a href="${safeUrl(content.origin)}" style="color:${INK};text-decoration:none;">${escapeHtml(content.siteName)}</a></td>
</tr></table></td></tr>
<tr><td style="background:#ffffff;border:1px solid ${LINE};border-radius:10px;padding:28px 28px 24px;font-family:${FONT};color:${INK};">
${content.eyebrow ? `<p style="margin:0 0 8px;font:600 12px ${FONT};letter-spacing:.04em;text-transform:uppercase;color:${MUTED};">${escapeHtml(content.eyebrow)}</p>` : ""}
<h1 style="margin:0 0 12px;font:700 20px/1.35 ${FONT};color:${INK};">${escapeHtml(content.heading)}</h1>
<p style="margin:0 0 18px;font:400 15px/1.55 ${FONT};color:${INK};">${escapeHtml(content.intro)}</p>
${quote ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;"><tr><td style="border-left:3px solid ${BRAND};background:#f6f8fb;padding:12px 14px;font:400 14px/1.55 ${FONT};color:${INK};">${escapeHtml(quote.text).replaceAll("\n", "<br>")}${quote.by ? `<div style="margin-top:8px;font:400 12px ${FONT};color:${MUTED};">${escapeHtml(quote.by)}</div>` : ""}</td></tr></table>` : ""}
${content.facts?.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">${content.facts.map(fact => `<tr><td style="padding:3px 16px 3px 0;font:400 13px ${FONT};color:${MUTED};white-space:nowrap;">${escapeHtml(fact.label)}</td><td style="padding:3px 0;font:600 13px ${FONT};color:${INK};">${escapeHtml(fact.value)}</td></tr>`).join("")}</table>` : ""}
${content.items?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border-top:1px solid ${LINE};">${content.items.map(item => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE};font:400 14px/1.4 ${FONT};"><span style="font:600 12px ${FONT};color:${MUTED};">${escapeHtml(item.label)}</span>&nbsp; <a href="${safeUrl(item.url)}" style="color:${BRAND};text-decoration:none;font-weight:600;">${escapeHtml(item.title)}</a>${item.note ? `<div style="font:400 12px ${FONT};color:${MUTED};margin-top:2px;">${escapeHtml(item.note)}</div>` : ""}</td></tr>`).join("")}</table>` : ""}
${content.button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 4px;"><tr><td style="border-radius:8px;background:${BRAND};"><a href="${safeUrl(content.button.url)}" style="display:inline-block;padding:11px 20px;font:600 14px ${FONT};color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(content.button.label)}</a></td></tr></table>` : ""}
</td></tr>
<tr><td style="padding:16px 8px 0;font:400 12px/1.6 ${FONT};color:${MUTED};">
You are getting this email because ${escapeHtml(content.reason)}. <a href="${safeUrl(content.settingsUrl)}" style="color:${MUTED};text-decoration:underline;">Choose which emails you get</a>.<br>${escapeHtml(content.siteName)} · ${escapeHtml(host)}
</td></tr>
</table></td></tr></table>
</body></html>`;
    const text = [
        content.eyebrow, content.heading, "", content.intro,
        ...(quote ? ["", ...quote.text.split("\n").map(line => `> ${line}`), ...(quote.by ? [`  ${quote.by}`] : [])] : []),
        ...(content.facts?.length ? ["", ...content.facts.map(fact => `${fact.label}: ${fact.value}`)] : []),
        ...(content.items?.length ? ["", ...content.items.map(item => `- ${item.label} ${item.title}${item.note ? ` (${item.note})` : ""}\n  ${item.url}`)] : []),
        ...(content.button ? ["", `${content.button.label}: ${content.button.url}`] : []),
        "", "--", `You are getting this email because ${content.reason}.`, `Choose which emails you get: ${content.settingsUrl}`, `${content.siteName} · ${host}`,
    ].filter(line => line !== undefined).join("\n");
    return { html, text };
}
