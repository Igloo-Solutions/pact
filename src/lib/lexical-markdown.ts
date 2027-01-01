import { marked, type Token, type Tokens } from "marked";

/** Conversion between the stored Lexical rich-text JSON and Markdown, for editing in PACT's content
 *  administration. It covers the node set the imported editor produced: paragraphs, headings,
 *  quotes, bullet/numbered/check lists, code blocks, horizontal rules, links, line breaks and text
 *  with bold, italic, underline, strikethrough, inline code, subscript and superscript. Anything
 *  else (uploads, relationship embeds, alignment, indentation, custom styles) is reported as
 *  unsupported, and the editor then keeps the exact JSON instead of flattening it. */
export type LexicalNode = { type: string; children?: LexicalNode[]; [key: string]: unknown };
export type LexicalRoot = { root: LexicalNode };

export const TEXT_FORMAT = { bold: 1, italic: 2, strikethrough: 4, underline: 8, code: 16, subscript: 32, superscript: 64, highlight: 128 } as const;

export type MarkdownConversion = { markdown: string; lossless: boolean; unsupported: string[] };

const text = (node: LexicalNode): string => String(node.text ?? "");
const escapeText = (value: string) => value.replace(/([\\`*_~<>[\]#])/g, "\\$1");

function inline(nodes: LexicalNode[] | undefined, problems: Set<string>): string {
    let out = "";
    for (const node of nodes ?? []) {
        switch (node.type) {
            case "text": {
                const format = Number(node.format ?? 0);
                if (typeof node.style === "string" && node.style) problems.add("text styles");
                let value = format & TEXT_FORMAT.code ? `\`${text(node).replaceAll("`", "\\`")}\`` : escapeText(text(node));
                if (format & TEXT_FORMAT.bold) value = `**${value}**`;
                if (format & TEXT_FORMAT.italic) value = `*${value}*`;
                if (format & TEXT_FORMAT.strikethrough) value = `~~${value}~~`;
                if (format & TEXT_FORMAT.underline) value = `<u>${value}</u>`;
                if (format & TEXT_FORMAT.subscript) value = `<sub>${value}</sub>`;
                if (format & TEXT_FORMAT.superscript) value = `<sup>${value}</sup>`;
                if (format & TEXT_FORMAT.highlight) problems.add("highlight");
                out += value;
                break;
            }
            case "linebreak": out += "  \n"; break;
            case "tab": out += "\t"; break;
            case "link": case "autolink": {
                const fields = (node.fields ?? {}) as { url?: string; linkType?: string; doc?: unknown };
                const url = String(fields.url ?? node.url ?? "");
                if (fields.linkType === "internal" || fields.doc) problems.add("internal document links");
                out += `[${inline(node.children, problems)}](${url})`;
                break;
            }
            default: problems.add(node.type); out += inline(node.children, problems);
        }
    }
    return out;
}

function block(node: LexicalNode, problems: Set<string>, depth = 0): string {
    if (Number(node.indent ?? 0) > 0 && node.type !== "listitem") problems.add("indentation");
    if (typeof node.format === "string" && node.format && node.format !== "left" && node.format !== "start") problems.add("alignment");
    switch (node.type) {
        case "paragraph": return inline(node.children, problems);
        case "heading": { const level = Number(String(node.tag ?? "h2").replace("h", "")) || 2; return `${"#".repeat(Math.min(Math.max(level, 1), 6))} ${inline(node.children, problems)}`; }
        case "quote": return inline(node.children, problems).split("\n").map(line => `> ${line}`).join("\n");
        case "code": { const language = typeof node.language === "string" ? node.language : ""; const body = (node.children ?? []).map(child => child.type === "linebreak" ? "\n" : child.type === "tab" ? "\t" : text(child)).join(""); return `\`\`\`${language}\n${body}\n\`\`\``; }
        case "horizontalrule": return "---";
        case "list": return list(node, problems, depth);
        default: problems.add(node.type); return inline(node.children, problems);
    }
}

function list(node: LexicalNode, problems: Set<string>, depth: number): string {
    const ordered = node.listType === "number" || node.tag === "ol";
    const check = node.listType === "check";
    let index = Number(node.start ?? 1) || 1;
    const lines: string[] = [];
    for (const item of node.children ?? []) {
        if (item.type !== "listitem") { problems.add(item.type); continue; }
        const nested = (item.children ?? []).filter(child => child.type === "list");
        const own = (item.children ?? []).filter(child => child.type !== "list");
        const marker = ordered ? `${index++}.` : "-";
        const box = check ? (item.checked ? "[x] " : "[ ] ") : "";
        const isInline = (child: LexicalNode) => ["text", "link", "autolink", "linebreak", "tab"].includes(child.type);
        const content = own.length === 1 && own[0].type === "paragraph" ? inline(own[0].children, problems) : own.every(isInline) ? inline(own, problems) : own.map(child => isInline(child) ? inline([child], problems) : block(child, problems, depth + 1)).join(" ");
        if (own.length || !nested.length) lines.push(`${"  ".repeat(depth)}${marker} ${box}${content}`);
        for (const child of nested) lines.push(list(child, problems, depth + 1));
    }
    return lines.join("\n");
}

export function lexicalToMarkdown(value: unknown): MarkdownConversion {
    const problems = new Set<string>();
    const root = (value as LexicalRoot | null)?.root;
    if (!root || typeof root !== "object") return { markdown: "", lossless: value == null, unsupported: value == null ? [] : ["not a Lexical document"] };
    const markdown = (root.children ?? []).map(node => block(node, problems)).join("\n\n");
    return { markdown, lossless: problems.size === 0, unsupported: [...problems].sort() };
}

// ---------------------------------------------------------------------------------------------

const textNode = (value: string, format: number): LexicalNode => ({ type: "text", text: value, format, detail: 0, mode: "normal", style: "", version: 1 });
const container = (type: string, children: LexicalNode[], extra: Record<string, unknown> = {}): LexicalNode => ({ type, children, direction: "ltr", format: "", indent: 0, version: 1, ...extra });
const paragraph = (children: LexicalNode[]) => container("paragraph", children, { textFormat: 0, textStyle: "" });
const TAG_FORMATS: Record<string, number> = { u: TEXT_FORMAT.underline, sub: TEXT_FORMAT.subscript, sup: TEXT_FORMAT.superscript, strong: TEXT_FORMAT.bold, b: TEXT_FORMAT.bold, em: TEXT_FORMAT.italic, i: TEXT_FORMAT.italic, s: TEXT_FORMAT.strikethrough, del: TEXT_FORMAT.strikethrough, code: TEXT_FORMAT.code };

function inlineNodes(tokens: Token[] | undefined, format: number, problems: Set<string>): LexicalNode[] {
    const out: LexicalNode[] = [];
    const stack: number[] = [];
    let active = format;
    for (const token of tokens ?? []) {
        switch (token.type) {
            case "text": case "escape": {
                const value = "tokens" in token && (token as Tokens.Text).tokens?.length ? null : (token as Tokens.Text).text;
                if (value === null) out.push(...inlineNodes((token as Tokens.Text).tokens, active, problems));
                else out.push(textNode(unescapeText(value), active));
                break;
            }
            case "strong": out.push(...inlineNodes(token.tokens, active | TEXT_FORMAT.bold, problems)); break;
            case "em": out.push(...inlineNodes(token.tokens, active | TEXT_FORMAT.italic, problems)); break;
            case "del": out.push(...inlineNodes(token.tokens, active | TEXT_FORMAT.strikethrough, problems)); break;
            case "codespan": out.push(textNode(unescapeText((token as Tokens.Codespan).text), active | TEXT_FORMAT.code)); break;
            case "br": out.push({ type: "linebreak", version: 1 }); break;
            case "link": out.push(container("link", inlineNodes(token.tokens, active, problems), { fields: { linkType: "custom", newTab: false, url: (token as Tokens.Link).href }, id: undefined })); break;
            case "html": {
                const match = /^<(\/?)(u|sub|sup|strong|b|em|i|s|del|code)>$/i.exec((token as Tokens.HTML).text.trim());
                if (!match) { problems.add("inline HTML"); out.push(textNode((token as Tokens.HTML).text, active)); break; }
                const bit = TAG_FORMATS[match[2].toLowerCase()];
                if (match[1]) { active = stack.pop() ?? format; } else { stack.push(active); active |= bit; }
                break;
            }
            default: problems.add(token.type); if ("tokens" in token) out.push(...inlineNodes((token as { tokens?: Token[] }).tokens, active, problems)); else if ("text" in token) out.push(textNode(String((token as { text: string }).text), active));
        }
    }
    return out;
}

const unescapeText = (value: string) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

function listNode(token: Tokens.List, problems: Set<string>): LexicalNode {
    const check = token.items.some(item => item.task);
    const listType = check ? "check" : token.ordered ? "number" : "bullet";
    let value = token.ordered ? Number(token.start) || 1 : 1;
    const items = token.items.map(item => {
        const children: LexicalNode[] = [];
        const paragraphs: LexicalNode[] = [];
        for (const child of item.tokens) {
            if (child.type === "list") { children.push(listNode(child as Tokens.List, problems)); continue; }
            if (child.type === "text") { paragraphs.push(...inlineNodes((child as Tokens.Text).tokens ?? [], 0, problems)); continue; }
            if (child.type === "paragraph") { if (paragraphs.length) paragraphs.push({ type: "linebreak", version: 1 }); paragraphs.push(...inlineNodes(child.tokens, 0, problems)); continue; }
            if (child.type === "space" || child.type === "checkbox") continue;
            problems.add(child.type);
        }
        return container("listitem", [...paragraphs, ...children], { value: value++, ...(check ? { checked: Boolean(item.checked) } : {}) });
    });
    return container("list", items, { listType, start: token.ordered ? Number(token.start) || 1 : 1, tag: token.ordered ? "ol" : "ul" });
}

export function markdownToLexical(markdown: string): { doc: LexicalRoot; unsupported: string[] } {
    const problems = new Set<string>();
    const tokens = marked.lexer(markdown ?? "", { gfm: true });
    const children: LexicalNode[] = [];
    for (const token of tokens) {
        switch (token.type) {
            case "space": break;
            case "paragraph": children.push(paragraph(inlineNodes(token.tokens, 0, problems))); break;
            case "heading": children.push(container("heading", inlineNodes(token.tokens, 0, problems), { tag: `h${Math.min(Math.max((token as Tokens.Heading).depth, 1), 6)}` })); break;
            case "blockquote": {
                const inner = (token as Tokens.Blockquote).tokens.flatMap(child => child.type === "paragraph" ? inlineNodes(child.tokens, 0, problems) : (problems.add(child.type), []));
                children.push(container("quote", inner));
                break;
            }
            case "code": children.push(container("code", (token as Tokens.Code).text.split("\n").flatMap((line, index) => index ? [{ type: "linebreak", version: 1 } as LexicalNode, textNode(line, 0)] : [textNode(line, 0)]), { language: (token as Tokens.Code).lang ?? "" })); break;
            case "hr": children.push({ type: "horizontalrule", version: 1 }); break;
            case "list": children.push(listNode(token as Tokens.List, problems)); break;
            case "html": problems.add("HTML blocks"); children.push(paragraph([textNode((token as Tokens.HTML).text, 0)])); break;
            case "table": problems.add("tables"); children.push(paragraph([textNode((token as Tokens.Table).raw, 0)])); break;
            default: problems.add(token.type); if ("text" in token) children.push(paragraph([textNode(String((token as { text: string }).text), 0)]));
        }
    }
    return { doc: { root: { type: "root", children, direction: "ltr", format: "", indent: 0, version: 1 } }, unsupported: [...problems].sort() };
}

/** True when the document survives a Markdown round trip unchanged in rendered content, so it is safe to edit
 *  as Markdown. Otherwise the editor works on the raw JSON. */
export function markdownRoundTripSafe(value: unknown): { safe: boolean; markdown: string; unsupported: string[] } {
    const first = lexicalToMarkdown(value);
    if (!first.lossless) return { safe: false, markdown: first.markdown, unsupported: first.unsupported };
    const back = markdownToLexical(first.markdown);
    if (back.unsupported.length) return { safe: false, markdown: first.markdown, unsupported: back.unsupported };
    const second = lexicalToMarkdown(back.doc);
    return { safe: second.lossless && second.markdown === first.markdown, markdown: first.markdown, unsupported: second.markdown === first.markdown ? second.unsupported : ["round trip changed the text"] };
}
