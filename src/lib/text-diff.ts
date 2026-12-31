/** A readable line-by-line comparison of two texts: what a reader sees as "before" and "after". */
export type DiffLine = { kind: "same" | "add" | "remove"; text: string };

const MAX_CELLS = 400_000;

/** Lines that stay, lines that go and lines that arrive, in reading order. Common leading and trailing
 *  lines are matched first; the middle uses a longest-common-subsequence when it is small enough,
 *  otherwise unique shared lines anchor smaller comparisons. */
export function diffLines(before: string, after: string): DiffLine[] {
    const a = before === "" ? [] : before.split("\n"), b = after === "" ? [] : after.split("\n");
    return compareLines(a, b);
}

function compareLines(a: string[], b: string[]): DiffLine[] {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length, endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    const head = a.slice(0, start).map(text => ({ kind: "same" as const, text }));
    const tail = a.slice(endA).map(text => ({ kind: "same" as const, text }));
    const midA = a.slice(start, endA), midB = b.slice(start, endB);
    return [...head, ...middle(midA, midB), ...tail];
}

function middle(a: string[], b: string[]): DiffLine[] {
    if (a.length === 0) return b.map(text => ({ kind: "add", text }));
    if (b.length === 0) return a.map(text => ({ kind: "remove", text }));
    if (a.length * b.length > MAX_CELLS) return anchoredMiddle(a, b);
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
        table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    const out: DiffLine[] = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { out.push({ kind: "same", text: a[i] }); i++; j++; }
        else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) out.push({ kind: "remove", text: a[i++] });
        else out.push({ kind: "add", text: b[j++] });
    }
    while (i < a.length) out.push({ kind: "remove", text: a[i++] });
    while (j < b.length) out.push({ kind: "add", text: b[j++] });
    return out;
}

/** Patience anchors keep distant edits in a long document separate without a quadratic table. */
function anchoredMiddle(a: string[], b: string[]): DiffLine[] {
    const positions = (lines: string[]) => {
        const found = new Map<string, number>();
        lines.forEach((line, index) => found.set(line, found.has(line) ? -1 : index));
        return found;
    };
    const left = positions(a), right = positions(b);
    const pairs = [...left].filter(([line, index]) => index >= 0 && (right.get(line) ?? -1) >= 0)
        .map(([line, index]) => ({ a: index, b: right.get(line)! }));
    const tails: number[] = [], previous = new Int32Array(pairs.length).fill(-1);
    pairs.forEach((pair, index) => {
        let low = 0, high = tails.length;
        while (low < high) { const mid = (low + high) >>> 1; if (pairs[tails[mid]].b < pair.b) low = mid + 1; else high = mid; }
        if (low) previous[index] = tails[low - 1];
        tails[low] = index;
    });
    if (!tails.length) return repeatedMiddle(a, b);
    const anchors: typeof pairs = [];
    for (let index = tails.at(-1)!; index >= 0; index = previous[index]) anchors.push(pairs[index]);
    anchors.reverse();
    const out: DiffLine[] = [];
    let ai = 0, bi = 0;
    for (const anchor of anchors) {
        for (const row of compareLines(a.slice(ai, anchor.a), b.slice(bi, anchor.b))) out.push(row);
        out.push({ kind: "same", text: a[anchor.a] });
        ai = anchor.a + 1; bi = anchor.b + 1;
    }
    for (const row of compareLines(a.slice(ai), b.slice(bi))) out.push(row);
    return out;
}

/** Repeated templates may have no unique anchors. Keep matching positions, or find a nearby
 *  synchronization point, so a small edit does not appear to replace the entire template. */
function repeatedMiddle(a: string[], b: string[]): DiffLine[] {
    const out: DiffLine[] = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { out.push({ kind: "same", text: a[i++] }); j++; continue; }
        if (a.length !== b.length) {
            const ahead = (lines: string[], start: number, text: string) => {
                for (let offset = 1; offset <= 64 && start + offset < lines.length; offset++) if (lines[start + offset] === text) return offset;
                return Infinity;
            };
            const added = ahead(b, j, a[i]), removed = ahead(a, i, b[j]);
            if (added < Infinity && added <= removed) { for (let end = j + added; j < end;) out.push({ kind: "add", text: b[j++] }); continue; }
            if (removed < Infinity) { for (let end = i + removed; i < end;) out.push({ kind: "remove", text: a[i++] }); continue; }
        }
        out.push({ kind: "remove", text: a[i++] }, { kind: "add", text: b[j++] });
    }
    while (i < a.length) out.push({ kind: "remove", text: a[i++] });
    while (j < b.length) out.push({ kind: "add", text: b[j++] });
    return out;
}

/** The one-line story of a change: how many lines move, and the first line that goes and the first that arrives. */
export function changeSummary(before: string | null, after: string): { added: number; removed: number; firstRemoved: string | null; firstAdded: string | null; isNew: boolean } {
    if (before == null) return { added: after === "" ? 0 : after.split("\n").length, removed: 0, firstRemoved: null, firstAdded: firstMeaningful(after.split("\n")), isNew: true };
    const lines = diffLines(before, after);
    const removed = lines.filter(l => l.kind === "remove"), added = lines.filter(l => l.kind === "add");
    return { added: added.length, removed: removed.length, firstRemoved: firstMeaningful(removed.map(l => l.text)), firstAdded: firstMeaningful(added.map(l => l.text)), isNew: false };
}

/** The first line with words in it, without markdown decoration, short enough for a row. */
function firstMeaningful(lines: string[]): string | null {
    const line = lines.map(l => l.replace(/^[#>*\-\s|]+/, "").replace(/[*_`]/g, "").trim()).find(l => /\w/.test(l));
    if (!line) return null;
    return line.length > 160 ? `${line.slice(0, 157).trimEnd()}…` : line;
}

/** A diff line with the numbers a reader needs to find it in each version, and which change it belongs to. */
export type DiffRow = DiffLine & { before: number | null; after: number | null; hunk: number | null };
/** One self-contained change: the lines that differ, plus a little unchanged text either side for context. */
export type Hunk = { index: number; rows: DiffRow[]; added: number; removed: number; beforeStart: number; afterStart: number; heading: string | null };
export type Diff = { rows: DiffRow[]; hunks: Hunk[]; added: number; removed: number; isNew: boolean };

/** The whole comparison in one shape: numbered lines, and those lines grouped into the separate
 *  changes a reader can look at, talk about and accept one at a time. Edits closer together than
 *  `context` lines read as one change, the way they would in a review on GitHub. */
export function buildDiff(before: string | null, after: string, context = 3): Diff {
    const lines = diffLines(before ?? "", after);
    const rows: DiffRow[] = [];
    let b = 0, a = 0;
    for (const line of lines) rows.push({ ...line, before: line.kind === "add" ? null : ++b, after: line.kind === "remove" ? null : ++a, hunk: null });
    // Group the changed lines. A short stretch of unchanged text between two edits keeps them together.
    const hunks: Hunk[] = [];
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].kind === "same") continue;
        let end = i;
        for (let j = i; j < rows.length; j++) {
            if (rows[j].kind !== "same") { end = j; continue; }
            if (j - end > context) break;
        }
        const index = hunks.length;
        for (let j = i; j <= end; j++) if (rows[j].kind !== "same") rows[j].hunk = index;
        const from = Math.max(0, i - context), to = Math.min(rows.length - 1, end + context);
        const body = rows.slice(from, to + 1);
        hunks.push({
            index, rows: body,
            added: body.filter(r => r.kind === "add").length, removed: body.filter(r => r.kind === "remove").length,
            beforeStart: body.find(r => r.before != null)?.before ?? 0, afterStart: body.find(r => r.after != null)?.after ?? 0,
            heading: headingAbove(rows, i),
        });
        i = end;
    }
    return { rows, hunks, added: rows.filter(r => r.kind === "add").length, removed: rows.filter(r => r.kind === "remove").length, isNew: before == null };
}

/** Where in the document this change sits, taken from the nearest heading above it. */
function headingAbove(rows: DiffRow[], from: number): string | null {
    for (let i = from; i >= 0; i--) {
        const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(rows[i].text);
        if (match) return match[2];
    }
    return null;
}

/** The text that results from accepting only some of the changes: the chosen lines arrive, the rest
 *  of the document stays exactly as it is approved today. */
export function mergeSelected(rows: DiffRow[], selected: ReadonlySet<number>): string {
    const out: string[] = [];
    for (const row of rows) {
        if (row.kind === "same") out.push(row.text);
        else if (row.hunk != null && selected.has(row.hunk) === (row.kind === "add")) out.push(row.text);
    }
    return out.join("\n");
}

/** The same comparison inside one line, word by word, so a reader sees the few words that moved
 *  instead of a whole line marked as replaced. */
export function diffWords(before: string, after: string): DiffLine[] {
    const a = before.split(/(\s+)/).filter(t => t !== ""), b = after.split(/(\s+)/).filter(t => t !== "");
    if (a.length * b.length > MAX_CELLS) return [{ kind: "remove", text: before }, { kind: "add", text: after }];
    const width = b.length + 1;
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
        table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    const parts: DiffLine[] = [];
    const push = (kind: DiffLine["kind"], text: string) => { const last = parts.at(-1); if (last?.kind === kind) last.text += text; else parts.push({ kind, text }); };
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
        else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) push("remove", a[i++]);
        else push("add", b[j++]);
    }
    while (i < a.length) push("remove", a[i++]);
    while (j < b.length) push("add", b[j++]);
    return parts;
}

/** How much of two lines is the same wording, from 0 to 1. Used to decide whether a removed line and
 *  an added line are one sentence being edited or two unrelated lines. */
export function similarity(before: string, after: string): number {
    if (before === after) return 1;
    if (!before.trim() || !after.trim()) return 0;
    const parts = diffWords(before, after);
    const same = parts.filter(p => p.kind === "same").reduce((n, p) => n + p.text.trim().length, 0);
    const total = Math.max(before.trim().length, after.trim().length);
    return total === 0 ? 0 : same / total;
}

/** Removed and added lines lined up side by side: an edited line keeps its pair, a line that only
 *  goes or only arrives faces a blank. */
export function alignRows(rows: DiffRow[]): { before: DiffRow | null; after: DiffRow | null; paired: boolean }[] {
    const out: { before: DiffRow | null; after: DiffRow | null; paired: boolean }[] = [];
    for (let i = 0; i < rows.length;) {
        if (rows[i].kind === "same") { out.push({ before: rows[i], after: rows[i], paired: false }); i++; continue; }
        const removed: DiffRow[] = [], added: DiffRow[] = [];
        while (i < rows.length && rows[i].kind === "remove") removed.push(rows[i++]);
        while (i < rows.length && rows[i].kind === "add") added.push(rows[i++]);
        for (let k = 0; k < Math.max(removed.length, added.length); k++) {
            const before = removed[k] ?? null, after = added[k] ?? null;
            out.push({ before, after, paired: !!before && !!after && similarity(before.text, after.text) >= 0.35 });
        }
    }
    return out;
}
