import { describe, expect, it } from "vitest";
import { alignRows, buildDiff, changeSummary, diffLines, diffWords, mergeSelected, similarity } from "./text-diff";

describe("diffLines", () => {
    it("keeps unchanged lines and marks the changed ones", () => {
        expect(diffLines("a\nb\nc", "a\nB\nc")).toEqual([{ kind: "same", text: "a" }, { kind: "remove", text: "b" }, { kind: "add", text: "B" }, { kind: "same", text: "c" }]);
    });
    it("treats an empty side as all added or all removed", () => {
        expect(diffLines("", "x\ny")).toEqual([{ kind: "add", text: "x" }, { kind: "add", text: "y" }]);
        expect(diffLines("x", "")).toEqual([{ kind: "remove", text: "x" }]);
        expect(diffLines("", "")).toEqual([]);
    });
    it("finds an insertion in the middle without losing the surrounding lines", () => {
        expect(diffLines("one\ntwo\nfour", "one\ntwo\nthree\nfour").map(l => l.kind)).toEqual(["same", "same", "add", "same"]);
    });
    it("falls back to a block replacement when the texts are too large to align", () => {
        const a = Array.from({ length: 700 }, (_, i) => `a${i}`).join("\n"), b = Array.from({ length: 700 }, (_, i) => `b${i}`).join("\n");
        const lines = diffLines(a, b);
        expect(lines.filter(l => l.kind === "remove")).toHaveLength(700);
        expect(lines.filter(l => l.kind === "add")).toHaveLength(700);
    });
});

describe("changeSummary", () => {
    it("tells a new document from an edit and picks the first line with words", () => {
        expect(changeSummary(null, "# Title\n\nBody text")).toMatchObject({ isNew: true, added: 3, removed: 0, firstAdded: "Title", firstRemoved: null });
        expect(changeSummary("# Title\n\nOld wording", "# Title\n\nNew wording")).toEqual({ isNew: false, added: 1, removed: 1, firstAdded: "New wording", firstRemoved: "Old wording" });
    });
    it("shortens a very long first line", () => {
        const long = "word ".repeat(80).trim();
        expect(changeSummary("", long).firstAdded).toHaveLength(158);
    });
});

describe("buildDiff", () => {
    const before = "# Title\n\nOne\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\nNine\nTen\nEleven\nTwelve";
    it("numbers the lines of each version and groups nearby edits into one change", () => {
        const diff = buildDiff("a\nb\nc", "a\nB\nc");
        expect(diff.hunks).toHaveLength(1);
        expect(diff.added).toBe(1);
        expect(diff.removed).toBe(1);
        expect(diff.rows.map(r => [r.kind, r.before, r.after])).toEqual([["same", 1, 1], ["remove", 2, null], ["add", null, 2], ["same", 3, 3]]);
    });
    it("keeps edits far apart as separate changes a reader can take one at a time", () => {
        const diff = buildDiff(before, before.replace("One", "1").replace("Twelve", "12"));
        expect(diff.hunks).toHaveLength(2);
        expect(diff.hunks.map(h => h.heading)).toEqual(["Title", "Title"]);
    });
    it("treats a document that does not exist yet as all new", () => {
        expect(buildDiff(null, "x\ny")).toMatchObject({ isNew: true, added: 2, removed: 0 });
    });
});

describe("mergeSelected", () => {
    const before = "# Title\n\nOne\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\nNine\nTen\nEleven\nTwelve";
    const after = before.replace("One", "1").replace("Twelve", "12");
    it("keeps only the chosen changes and leaves the rest as the document reads today", () => {
        const diff = buildDiff(before, after);
        expect(mergeSelected(diff.rows, new Set([0]))).toBe(before.replace("One", "1"));
        expect(mergeSelected(diff.rows, new Set([1]))).toBe(before.replace("Twelve", "12"));
        expect(mergeSelected(diff.rows, new Set([0, 1]))).toBe(after);
        expect(mergeSelected(diff.rows, new Set())).toBe(before);
    });
});

describe("diffWords", () => {
    it("marks only the words that moved", () => {
        expect(diffWords("Figma is the source of truth.", "Figma is out of date.")).toEqual([
            { kind: "same", text: "Figma is " }, { kind: "remove", text: "the source" }, { kind: "add", text: "out" }, { kind: "same", text: " of " }, { kind: "remove", text: "truth." }, { kind: "add", text: "date." },
        ]);
    });
    it("reads two unrelated lines as unrelated", () => {
        expect(similarity("Figma is the source of truth.", "Figma is out of date.")).toBeGreaterThan(0.3);
        expect(similarity("Brand colors are fixed.", "Ship the invoice importer.")).toBeLessThan(0.2);
    });
});

describe("alignRows", () => {
    it("puts an edited line opposite the line it replaces, and a new line opposite a blank", () => {
        const diff = buildDiff("one\ntwo", "one\ntwo\nthree");
        const pairs = alignRows(diff.rows);
        expect(pairs.at(-1)).toMatchObject({ before: null, paired: false });
        expect(pairs.at(-1)!.after!.text).toBe("three");
    });
});
