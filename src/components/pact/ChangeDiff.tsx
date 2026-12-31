"use client";
import { useMemo } from "react";
import { Columns2, FileText, Rows3 } from "lucide-react";
import { alignRows, buildDiff, diffWords, type Diff, type DiffLine, type DiffRow, type Hunk } from "@/lib/text-diff";
import { renderMarkdown, renderRedline } from "@/lib/markdown-html";

export const DIFF_VIEWS = ["redline", "unified", "split"] as const;
export type DiffView = (typeof DIFF_VIEWS)[number];
const VIEW_LABELS: Record<DiffView, string> = { redline: "Redlined document", unified: "Unified", split: "Side by side" };
const VIEW_ICONS: Record<DiffView, typeof FileText> = { redline: FileText, unified: Rows3, split: Columns2 };

/** The current wording against the proposed wording, in whichever way a reader wants to look at it:
 *  as the document it will become with the edits marked in place, or line by line the way a code
 *  review shows them. When `selected` is given the reader can pick changes one at a time. */
export function ChangeDiff({ diff, after, view, onView, selected, onSelect, label = "Current wording and proposed line changes", beforeLabel = "Current wording", afterLabel = "Proposed replacement" }: {
    diff: Diff; after: string; view: DiffView; onView: (view: DiffView) => void;
    selected?: ReadonlySet<number>; onSelect?: (hunk: number, on: boolean) => void;
    label?: string; beforeLabel?: string; afterLabel?: string;
}) {
    const same = diff.hunks.length === 0;
    return <section className="change-diff" aria-label={label}>
        <header className="change-diff-head">
            <p className="change-diff-count">{same ? "No text differences" : <>{diff.hunks.length} change{diff.hunks.length === 1 ? "" : "s"}<span className="diff-tally"><span className="diff-tally-add">+{diff.added}</span><span className="diff-tally-remove">−{diff.removed}</span></span></>}</p>
            <div className="segmented" role="group" aria-label="How to show the comparison">
                {DIFF_VIEWS.map(option => { const Icon = VIEW_ICONS[option]; return <button key={option} type="button" aria-pressed={view === option} onClick={() => onView(option)}><Icon size={13} aria-hidden="true" />{VIEW_LABELS[option]}</button>; })}
            </div>
        </header>
        {same
            ? <div className="change-diff-body is-unchanged"><RenderedMarkdown markdown={after} /></div>
            : view === "redline" ? <Redline diff={diff} selected={selected} onSelect={onSelect} />
                : view === "split" ? <SplitDiff diff={diff} selected={selected} onSelect={onSelect} beforeLabel={beforeLabel} afterLabel={afterLabel} />
                    : <UnifiedDiff diff={diff} selected={selected} onSelect={onSelect} />}
    </section>;
}

function RenderedMarkdown({ markdown, redline = false }: { markdown: string; redline?: boolean }) {
    const html = useMemo(() => (redline ? renderRedline : renderMarkdown)(markdown), [markdown, redline]);
    return <div className="wiki-prose" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The heading of one change: where it sits in the document, how big it is, and the tick that keeps it. */
function HunkHead({ hunk, selected, onSelect }: { hunk: Hunk; selected?: ReadonlySet<number>; onSelect?: (hunk: number, on: boolean) => void }) {
    const label = `Change ${hunk.index + 1}${hunk.heading ? ` under “${hunk.heading}”` : ""}`;
    return <div className="hunk-head">
        {onSelect && selected
            ? <label className="hunk-pick"><input type="checkbox" checked={selected.has(hunk.index)} onChange={e => onSelect(hunk.index, e.target.checked)} aria-label={`Include ${label}`} />Change {hunk.index + 1}</label>
            : <span className="hunk-name">Change {hunk.index + 1}</span>}
        {hunk.heading && <span className="hunk-where">{hunk.heading}</span>}
        <span className="hunk-lines">Line {hunk.afterStart || hunk.beforeStart}</span>
        <span className="diff-tally"><span className="diff-tally-add">+{hunk.added}</span><span className="diff-tally-remove">−{hunk.removed}</span></span>
    </div>;
}

/** The document as it would read, with the wording that goes struck through and the wording that
 *  arrives underlined, in place. This is the view for people who are agreeing to the words. */
function Redline({ diff, selected, onSelect }: { diff: Diff; selected?: ReadonlySet<number>; onSelect?: (hunk: number, on: boolean) => void }) {
    const blocks = useMemo(() => redlineBlocks(diff), [diff]);
    return <div className="change-diff-body is-redline">
        {blocks.map((block, i) => block.hunk == null
            ? <RenderedMarkdown key={i} markdown={block.markdown} />
            : <div key={i} className={`redline-block${selected && !selected.has(block.hunk) ? " is-dropped" : ""}`}>
                {diff.hunks[block.hunk] && <HunkHead hunk={diff.hunks[block.hunk]} selected={selected} onSelect={onSelect} />}
                <RenderedMarkdown markdown={block.markdown} redline />
            </div>)}
    </div>;
}

/** Unchanged text stays one block of markdown; each change becomes one block where edited sentences
 *  carry their own deletions and insertions, and whole lines that only go or only arrive are marked
 *  as a whole. */
function redlineBlocks(diff: Diff): { hunk: number | null; markdown: string }[] {
    const blocks: { hunk: number | null; markdown: string }[] = [];
    const push = (hunk: number | null, text: string) => { const last = blocks.at(-1); if (last && last.hunk === hunk) last.markdown += `\n${text}`; else blocks.push({ hunk, markdown: text }); };
    for (const pair of alignRows(diff.rows)) {
        if (pair.before && pair.after && pair.before === pair.after) { push(null, pair.before.text); continue; }
        const hunk = pair.before?.hunk ?? pair.after?.hunk ?? null;
        if (pair.paired && pair.before && pair.after) push(hunk, inlineRedline(pair.before.text, pair.after.text));
        else {
            if (pair.before) push(hunk, mark("del", pair.before.text));
            if (pair.after) push(hunk, mark("ins", pair.after.text));
        }
    }
    return blocks;
}

/** A whole line that goes or arrives, kept as the markdown it is so a heading still reads as a heading. */
function mark(tag: "ins" | "del", line: string): string {
    if (!line.trim()) return line;
    const prefix = /^(\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s?)*)/.exec(line)?.[1] ?? "";
    return `${prefix}<${tag}>${line.slice(prefix.length)}</${tag}>`;
}

/** An edited sentence with only the words that moved marked, the way a redlined contract reads. */
function inlineRedline(before: string, after: string): string {
    return diffWords(before, after).map(part => part.kind === "same" ? part.text : `<${part.kind === "add" ? "ins" : "del"}>${part.text}</${part.kind === "add" ? "ins" : "del"}>`).join("");
}

/** Line by line, the way a code review shows it: numbers down the side, a gutter that says whether
 *  the line goes or arrives, and the words that changed highlighted inside the line. */
function UnifiedDiff({ diff, selected, onSelect }: { diff: Diff; selected?: ReadonlySet<number>; onSelect?: (hunk: number, on: boolean) => void }) {
    return <div className="change-diff-body is-code">
        {diff.hunks.map(hunk => <div key={hunk.index} className={`hunk${selected && !selected.has(hunk.index) ? " is-dropped" : ""}`}>
            <HunkHead hunk={hunk} selected={selected} onSelect={onSelect} />
            <table className="diff-table"><tbody>{alignRows(hunk.rows).flatMap((pair, i) => {
                if (pair.before && pair.after && pair.before === pair.after) return [<DiffLineRow key={`s${i}`} kind="same" row={pair.before} />];
                const words = pair.paired && pair.before && pair.after ? diffWords(pair.before.text, pair.after.text) : null;
                return [
                    pair.before ? <DiffLineRow key={`r${i}`} kind="remove" row={pair.before} words={words} /> : null,
                    pair.after ? <DiffLineRow key={`a${i}`} kind="add" row={pair.after} words={words} /> : null,
                ].filter(Boolean);
            })}</tbody></table>
        </div>)}
    </div>;
}

function DiffLineRow({ kind, row, words }: { kind: DiffRow["kind"]; row: DiffRow; words?: DiffLine[] | null }) {
    return <tr className={`diff-${kind}`}>
        <td className="diff-num">{row.before ?? ""}</td><td className="diff-num">{row.after ?? ""}</td>
        <td className="diff-sign" aria-hidden="true">{kind === "add" ? "+" : kind === "remove" ? "−" : ""}</td>
        <td className="diff-text"><DiffText kind={kind} text={row.text} words={words} /></td>
    </tr>;
}

/** The line itself. On an edited line the untouched words stay plain and only the moved words are
 *  highlighted, so the eye goes straight to what is new. */
function DiffText({ kind, text, words }: { kind: DiffRow["kind"]; text: string; words?: DiffLine[] | null }) {
    if (!words || kind === "same") return <>{text || " "}</>;
    const keep = kind === "add" ? "add" : "remove";
    return <>{words.filter(part => part.kind === "same" || part.kind === keep).map((part, i) => part.kind === "same" ? <span key={i}>{part.text}</span> : <mark key={i} className={`word-${part.kind}`}>{part.text}</mark>)}</>;
}

/** The two versions next to each other, aligned line for line: today's wording on the left, the
 *  proposed wording on the right. */
function SplitDiff({ diff, selected, onSelect, beforeLabel, afterLabel }: { diff: Diff; selected?: ReadonlySet<number>; onSelect?: (hunk: number, on: boolean) => void; beforeLabel: string; afterLabel: string }) {
    return <div className="change-diff-body is-code is-split">
        <div className="split-head"><span>{beforeLabel}</span><span>{afterLabel}</span></div>
        {diff.hunks.map(hunk => <div key={hunk.index} className={`hunk${selected && !selected.has(hunk.index) ? " is-dropped" : ""}`}>
            <HunkHead hunk={hunk} selected={selected} onSelect={onSelect} />
            <table className="diff-table is-split"><tbody>{alignRows(hunk.rows).map((pair, i) => {
                const unchanged = pair.before && pair.after && pair.before === pair.after;
                const words = pair.paired && pair.before && pair.after ? diffWords(pair.before.text, pair.after.text) : null;
                return <tr key={i}>
                    <td className="diff-num">{pair.before?.before ?? ""}</td>
                    <td className={`diff-text ${unchanged ? "diff-same" : pair.before ? "diff-remove" : "diff-blank"}`}>{pair.before ? <DiffText kind={unchanged ? "same" : "remove"} text={pair.before.text} words={words} /> : null}</td>
                    <td className="diff-num">{pair.after?.after ?? ""}</td>
                    <td className={`diff-text ${unchanged ? "diff-same" : pair.after ? "diff-add" : "diff-blank"}`}>{pair.after ? <DiffText kind={unchanged ? "same" : "add"} text={pair.after.text} words={words} /> : null}</td>
                </tr>;
            })}</tbody></table>
        </div>)}
    </div>;
}

/** The small comparison shown inside a list row: the same rendering, only the changed lines, and no
 *  view controls. A reader opens the change itself to work with it. */
export function DiffPreview({ before, after, limit = 14 }: { before: string | null; after: string; limit?: number }) {
    const diff = useMemo(() => buildDiff(before, after, 1), [before, after]);
    // Each change keeps its own block, so a reader never reads two distant edits as one passage.
    const shown = useMemo(() => { let budget = limit; return diff.hunks.map(hunk => { const rows = hunk.rows.slice(0, Math.max(0, budget)); budget -= rows.length; return { hunk, rows }; }).filter(part => part.rows.length > 0); }, [diff, limit]);
    const total = diff.hunks.reduce((n, h) => n + h.rows.length, 0), drawn = shown.reduce((n, part) => n + part.rows.length, 0);
    return <div className="change-diff-body is-code is-preview">
        {shown.map(({ hunk, rows }) => <table key={hunk.index} className="diff-table"><tbody>{rows.map((row, i) => <DiffLineRow key={i} kind={row.kind} row={row} />)}</tbody></table>)}
        {total > drawn && <p className="diff-more">{total - drawn} more lines in this change.</p>}
    </div>;
}
