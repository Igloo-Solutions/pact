import { describe, expect, it } from "vitest";
import { classificationLabel, contentStatusLabel, formatDate, pageStatusLabel, revisionLabel } from "./labels";

describe("labels", () => {
    it("maps known enums to reader wording", () => {
        expect(classificationLabel("legacy")).toBe("Imported");
        expect(classificationLabel("approved")).toBe("Approved");
        expect(pageStatusLabel("living")).toBe("Living document");
        expect(contentStatusLabel("awaiting-kit")).toBe("Awaiting brand kit");
    });
    it("never renders an unknown enum as raw code", () => {
        expect(classificationLabel("some_new-value")).toBe("Some new value");
        expect(classificationLabel(null)).toBe("Unclassified");
    });
    it("describes revisions in plain words", () => {
        expect(revisionLabel(0, 0)).toBe("No published version");
        expect(revisionLabel(3, 3)).toBe("Current version 3");
        expect(revisionLabel(1, 3)).toBe("Earlier version 1 of 3");
    });
    it("formats dates and tolerates bad input", () => {
        expect(formatDate("2026-09-15T12:00:00Z")).toMatch(/2026/);
        expect(formatDate("not a date")).toBe("");
        // A due date is a calendar day, so it reads as that day in every timezone.
        expect(formatDate("2026-12-19")).toBe(new Date(2026, 11, 19).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }));
        expect(formatDate(null)).toBe("");
    });
});
