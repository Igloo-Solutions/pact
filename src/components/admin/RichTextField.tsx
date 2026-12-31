"use client";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { lexicalToMarkdown, markdownRoundTripSafe, markdownToLexical } from "@/lib/lexical-markdown";
import { renderMarkdown } from "@/lib/markdown-html";

/** Editing for stored Lexical rich text. Documents made of the supported node set are edited as Markdown
 *  and converted back on save, so the stored JSON keeps its formatting. Anything the conversion cannot
 *  express stays exactly as stored and is edited as JSON, so no formatting is flattened silently. */
export function RichTextField({ name, value, onChange }: { name: string; value: unknown; onChange: (next: unknown) => void }) {
    const analysis = useMemo(() => markdownRoundTripSafe(value), [value]);
    const [mode, setMode] = useState<"markdown" | "json">(analysis.safe || value == null ? "markdown" : "json");
    const [markdown, setMarkdown] = useState(analysis.markdown);
    const [json, setJson] = useState(() => value == null ? "" : JSON.stringify(value, null, 2));
    const [problem, setProblem] = useState("");
    const preview = useMemo(() => renderMarkdown(mode === "markdown" ? markdown : lexicalToMarkdown(value).markdown), [markdown, mode, value]);
    function applyMarkdown(next: string) {
        setMarkdown(next);
        const converted = markdownToLexical(next);
        setProblem(converted.unsupported.length ? `Not stored as rich text: ${converted.unsupported.join(", ")}. Use JSON mode for these.` : "");
        onChange(next.trim() ? converted.doc : null);
    }
    function applyJson(next: string) {
        setJson(next);
        if (!next.trim()) { setProblem(""); onChange(null); return; }
        try { const parsed = JSON.parse(next) as { root?: { type?: string } }; if (!parsed || typeof parsed !== "object" || parsed.root?.type !== "root") throw new Error("Rich text JSON needs a root node"); setProblem(""); onChange(parsed); }
        catch (error) { setProblem(error instanceof Error ? error.message : "Invalid JSON"); }
    }
    return <div className="admin-richtext" data-field={name}>
        <div className="admin-richtext-bar">
            <span className="muted">{analysis.safe ? "Editable as Markdown; formatting is kept." : value == null ? "Empty" : `Contains ${analysis.unsupported.join(", ")}: edit as JSON to keep it exact.`}</span>
            <span><Button type="button" size="sm" variant="outline" aria-pressed={mode === "markdown"} disabled={!analysis.safe && value != null} onClick={() => setMode("markdown")}>Markdown</Button><Button type="button" size="sm" variant="outline" aria-pressed={mode === "json"} onClick={() => setMode("json")}>JSON</Button></span>
        </div>
        {mode === "markdown"
            ? <textarea aria-label={`${name} as Markdown`} rows={14} value={markdown} onChange={event => applyMarkdown(event.target.value)} spellCheck />
            : <textarea aria-label={`${name} as Lexical JSON`} rows={18} value={json} onChange={event => applyJson(event.target.value)} spellCheck={false} className="admin-json" />}
        {problem && <p className="admin-field-problem">{problem}</p>}
        <details><summary>Preview</summary><div className="wiki-prose admin-preview" dangerouslySetInnerHTML={{ __html: preview }} /></details>
    </div>;
}
