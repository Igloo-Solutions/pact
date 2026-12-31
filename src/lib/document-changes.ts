import { z } from "zod";
import { diffLines } from "./text-diff";

/** Every location is in the unchanged baseline, with exact text to check before editing. */
export const documentChange = z.object({
    startLine: z.number().int().positive(),
    removed: z.array(z.string().max(500000).refine(line => !line.includes("\n"), "Use one string per line")).max(50000),
    added: z.array(z.string().max(500000).refine(line => !line.includes("\n"), "Use one string per line")).max(50000),
}).strict();
export const documentChanges = z.array(documentChange).max(1000);
export type DocumentChange = z.infer<typeof documentChange>;

/** Apply sorted, non-overlapping edits without searching for or replacing other text. */
export function applyDocumentChanges(baseline: string, changes: DocumentChange[]): string {
    const lines = baseline.split("\n"), result: string[] = [];
    let cursor = 0, previousStart = -1;
    for (const change of changes) {
        const start = change.startLine - 1;
        if (start <= previousStart || start < cursor || start > lines.length || start + change.removed.length > lines.length)
            throw new Error("Changes must be ordered, non-overlapping and within the baseline lines.");
        if (!change.removed.length && !change.added.length) throw new Error("Each change must add or remove text.");
        if (change.removed.some((line, index) => line !== lines[start + index]))
            throw new Error(`The text at baseline line ${change.startLine} differs. Read the current master and rebase the edits.`);
        for (let index = cursor; index < start; index++) result.push(lines[index]);
        for (const line of change.added) result.push(line);
        cursor = start + change.removed.length;
        previousStart = start;
    }
    for (let index = cursor; index < lines.length; index++) result.push(lines[index]);
    const body = result.join("\n");
    if (!body.trim()) throw new Error("An amendment cannot empty the master document.");
    if (body.length > 500000) throw new Error("The resulting document exceeds 500000 characters.");
    return body;
}

/** The browser editor starts with the master; only its changed lines are sent to the server. */
export function changesFromText(baseline: string, result: string): DocumentChange[] {
    const changes: DocumentChange[] = [];
    let line = 1, current: DocumentChange | undefined;
    for (const row of diffLines(baseline, result)) {
        if (row.kind === "same") { current = undefined; line++; continue; }
        if (!current) { current = { startLine: line, removed: [], added: [] }; changes.push(current); }
        if (row.kind === "remove") { current.removed.push(row.text); line++; }
        else current.added.push(row.text);
    }
    return changes;
}

export type ChangeFinding = { code: string; message: string; blocking: boolean };

/** These checks are conservative structural checks, not a claim to understand the subject. */
export function inspectAmendment(baseline: string, body: string, removalReason?: string): ChangeFinding[] {
    const findings: ChangeFinding[] = [];
    const diff = diffLines(baseline, body);
    const meaningful = (text: string) => text.trim().length > 0;
    const original = baseline.split("\n").filter(meaningful);
    const removed = diff.filter(row => row.kind === "remove" && meaningful(row.text));
    const retained = diff.filter(row => row.kind === "same" && meaningful(row.text));
    if (original.length > 1 && (!retained.length || removed.length / original.length >= 0.8))
        findings.push({ code: "whole-document-replacement", blocking: true, message: "These edits replace most or all of the master. Amend its relevant sections and preserve the other content." });
    if (original.length >= 10 && removed.length / original.length >= 0.3)
        findings.push({ code: "large-removal", blocking: !removalReason?.trim(), message: `${removed.length} of ${original.length} nonblank baseline lines are removed or changed. Explain this removal for the human reviewers in removalReason.` });
    const newLines = diff.filter(row => row.kind === "add").map(row => row.text).join("\n");
    if (/(?:^|\n)\s*(?:#{1,6}\s*)?(?:patch memo|amendment memo|instructions to (?:replace|amend))\b/i.test(newLines)
        || /(?:^|\n)\s*(?:[-*]\s*)?(?:replace|insert|delete)\s+(?:§\s*\d|section\s+\d|Q\d+)\b/i.test(newLines))
        findings.push({ code: "amendment-memo", blocking: true, message: "The added text reads as amendment instructions. Put the actual revised wording in the line edits and keep the explanation in rationale." });
    return findings;
}

/** Strip amendment wrappers and publication versions when comparing subject names. */
export function subjectTitle(title: string): string {
    return title.toLowerCase().normalize("NFKC")
        .replace(/\bv?\d+(?:\.\d+)+\b/g, " ")
        .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
        .replace(/\b(?:patch|amendment|amendments|update|updated|proposal|proposed|consolidated|memo|draft|version)\b/g, " ")
        .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
