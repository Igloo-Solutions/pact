import { describe, expect, it } from "vitest";
import { TEXT_FORMAT, lexicalToMarkdown, markdownRoundTripSafe, markdownToLexical } from "./lexical-markdown";

const text = (value: string, format = 0) => ({ type: "text", text: value, format, detail: 0, mode: "normal", style: "", version: 1 });
const doc = (children: unknown[]) => ({ root: { type: "root", children, direction: "ltr", format: "", indent: 0, version: 1 } });

describe("Lexical and Markdown", () => {
    it("renders the supported node set to Markdown and back without loss", () => {
        const stored = doc([
            { type: "heading", tag: "h2", children: [text("Title")], direction: "ltr", format: "", indent: 0, version: 1 },
            { type: "paragraph", children: [text("Plain "), text("bold", TEXT_FORMAT.bold), text(" and "), text("code", TEXT_FORMAT.code), text(" and "), { type: "link", fields: { url: "https://example.test/a", linkType: "custom", newTab: false }, children: [text("a link")], direction: "ltr", format: "", indent: 0, version: 1 }], direction: "ltr", format: "", indent: 0, version: 1 },
            { type: "list", listType: "bullet", tag: "ul", start: 1, children: [
                { type: "listitem", value: 1, children: [text("one")], direction: "ltr", format: "", indent: 0, version: 1 },
                { type: "listitem", value: 2, children: [text("two "), text("under", TEXT_FORMAT.underline)], direction: "ltr", format: "", indent: 0, version: 1 },
            ], direction: "ltr", format: "", indent: 0, version: 1 },
            { type: "quote", children: [text("Quoted")], direction: "ltr", format: "", indent: 0, version: 1 },
            { type: "code", language: "ts", children: [text("const a = 1;"), { type: "linebreak", version: 1 }, text("const b = 2;")], direction: "ltr", format: "", indent: 0, version: 1 },
            { type: "horizontalrule", version: 1 },
        ]);
        const converted = lexicalToMarkdown(stored);
        expect(converted.lossless).toBe(true);
        expect(converted.markdown).toBe("## Title\n\nPlain **bold** and `code` and [a link](https://example.test/a)\n\n- one\n- two <u>under</u>\n\n> Quoted\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\n---");
        const back = markdownToLexical(converted.markdown);
        expect(back.unsupported).toEqual([]);
        expect(lexicalToMarkdown(back.doc).markdown).toBe(converted.markdown);
        const nodes = back.doc.root.children ?? [];
        expect(nodes[1].children?.[1]).toMatchObject({ type: "text", text: "bold", format: TEXT_FORMAT.bold });
        expect(nodes[2].children?.[1].children?.[1]).toMatchObject({ text: "under", format: TEXT_FORMAT.underline });
        expect(markdownRoundTripSafe(stored).safe).toBe(true);
    });
    it("reports nodes it cannot express so the editor keeps the exact JSON", () => {
        const stored = doc([{ type: "paragraph", format: "center", children: [text("centered")], direction: "ltr", indent: 0, version: 1 }, { type: "upload", relationTo: "media", value: 3, version: 1 }]);
        const converted = lexicalToMarkdown(stored);
        expect(converted.lossless).toBe(false);
        expect(converted.unsupported).toEqual(["alignment", "upload"]);
        expect(markdownRoundTripSafe(stored).safe).toBe(false);
        expect(markdownToLexical("| a | b |\n|---|---|\n| 1 | 2 |").unsupported).toEqual(["tables"]);
    });
    it("keeps ordered, nested and check lists", () => {
        const back = markdownToLexical("1. first\n2. second\n   - nested\n\n- [x] done\n- [ ] open");
        expect(back.unsupported).toEqual([]);
        const [ordered, checks] = back.doc.root.children as unknown as { listType: string; children: { value: number; checked?: boolean; children: { type: string }[] }[] }[];
        expect(ordered.listType).toBe("number"); expect(ordered.children[1].children.some(child => child.type === "list")).toBe(true);
        expect(checks.listType).toBe("check"); expect(checks.children.map(item => item.checked)).toEqual([true, false]);
        expect(lexicalToMarkdown(back.doc).markdown).toBe("1. first\n2. second\n  - nested\n\n- [x] done\n- [ ] open");
    });
});

it("decodes an HTML code once, so a code written out in full stays as written", () => {
    expect(JSON.stringify(markdownToLexical("Use &amp;lt; for a bracket, and A &amp; B"))).toContain("Use &lt; for a bracket, and A & B");
});
