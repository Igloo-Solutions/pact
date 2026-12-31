import { describe, expect, it } from "vitest";
import { applyDocumentChanges, changesFromText, documentChanges, inspectAmendment, subjectTitle } from "./document-changes";

describe("checked document line edits", () => {
    it("preserves untouched sections, repeated lines, Unicode and the final newline", () => {
        const baseline = "# Policy\n\n## Collection\nSame wording.\n\n## Retention\nSame wording.\nKeep café data for 30 days.\n\n## Rights\nContact us.\n";
        const result = applyDocumentChanges(baseline, [{ startLine: 8, removed: ["Keep café data for 30 days."], added: ["Keep café data for 60 days."] }]);
        expect(result).toBe(baseline.replace("30 days", "60 days"));
        expect(result.endsWith("\n")).toBe(true);
        expect(applyDocumentChanges(baseline, changesFromText(baseline, result))).toBe(result);
    });
    it("adds and deletes at exact positions, using one unchanged baseline for every edit", () => {
        expect(applyDocumentChanges("A\nB\nC\nD", [
            { startLine: 2, removed: ["B"], added: [] },
            { startLine: 4, removed: [], added: ["Before D"] },
            { startLine: 5, removed: [], added: ["After D"] },
        ])).toBe("A\nC\nBefore D\nD\nAfter D");
    });
    it("refuses stale, overlapping, out-of-order and out-of-range edits", () => {
        for (const edits of [
            [{ startLine: 2, removed: ["Wrong"], added: ["Changed"] }],
            [{ startLine: 2, removed: ["B", "C"], added: [] }, { startLine: 3, removed: ["C"], added: ["New"] }],
            [{ startLine: 3, removed: ["C"], added: [] }, { startLine: 2, removed: ["B"], added: ["New"] }],
            [{ startLine: 5, removed: [], added: ["New"] }],
        ]) expect(() => applyDocumentChanges("A\nB\nC", edits)).toThrow();
        expect(documentChanges.safeParse([{ startLine: 1, removed: ["A\nB"], added: [] }]).success).toBe(false);
    });
    it("blocks a memo and a wholesale replacement while allowing normal explanatory sections", () => {
        const baseline = "# Terms\n" + Array.from({ length: 15 }, (_, index) => `Section ${index + 1}: operative text.`).join("\n");
        expect(inspectAmendment(baseline, "# Terms\nPatch memo\nReplace section 2 with something.", "An explanation").some(f => f.code === "whole-document-replacement" && f.blocking)).toBe(true);
        expect(inspectAmendment(baseline, baseline + "\n## Why this design\nThe original tradeoff remains useful.")).toEqual([]);
        expect(inspectAmendment(baseline, baseline + "\nReplace section 2 with something.").some(f => f.code === "amendment-memo")).toBe(true);
        const short = "# Policy\nCollection rule\nRetention rule\nAccess rule\nDeletion rule\nExport rule";
        expect(inspectAmendment(short, "# Policy\nEntirely different wording")).toContainEqual(expect.objectContaining({ code: "whole-document-replacement", blocking: true }));
    });
    it("requires a removal explanation for a substantial scoped rewrite", () => {
        const baseline = Array.from({ length: 12 }, (_, index) => `Section ${index + 1}`).join("\n");
        const result = baseline.replace("Section 2\nSection 3\nSection 4\nSection 5", "Reviewed wording");
        expect(inspectAmendment(baseline, result)).toContainEqual(expect.objectContaining({ code: "large-removal", blocking: true }));
        expect(inspectAmendment(baseline, result, "Four overlapping sections are consolidated after review.")).toContainEqual(expect.objectContaining({ code: "large-removal", blocking: false }));
    });
    it("compares amendment wrapper titles without treating an independent design as the master", () => {
        expect(subjectTitle("Privacy Policy amendment v3.2")).toBe(subjectTitle("Privacy Policy"));
        expect(subjectTitle("Privacy storage architecture")).not.toBe(subjectTitle("Privacy Policy"));
    });
    it("keeps distant edits in a long master small and preserves the intervening sections", () => {
        const baseline = Array.from({ length: 1500 }, (_, index) => `Clause ${index}: retained policy text.`).join("\n");
        const result = baseline.replace("Clause 10:", "Updated clause 10:").replace("Clause 1400:", "Updated clause 1400:");
        const changes = changesFromText(baseline, result);
        expect(changes).toHaveLength(2);
        expect(changes.map(change => change.removed.length)).toEqual([1, 1]);
        expect(applyDocumentChanges(baseline, changes)).toBe(result);
        expect(inspectAmendment(baseline, result)).toEqual([]);
    });
    it("keeps small edits to a long repeated template from becoming a wholesale diff", () => {
        const lines = Array.from({ length: 1500 }, () => "Repeated section text");
        const baseline = lines.join("\n");
        lines[10] = "First scoped correction"; lines[1400] = "Second scoped correction";
        for (const result of [lines.join("\n"), [...lines.slice(0, 750), "Inserted clause", ...lines.slice(750)].join("\n")]) {
            const changes = changesFromText(baseline, result);
            expect(changes.reduce((count, change) => count + change.removed.length, 0)).toBeLessThan(5);
            expect(applyDocumentChanges(baseline, changes)).toBe(result);
            expect(inspectAmendment(baseline, result)).toEqual([]);
        }
    });
});
