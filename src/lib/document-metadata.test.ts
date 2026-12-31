import { describe, expect, it } from "vitest";
import { inspectDocumentMetadata } from "./document-metadata";

describe("advisory document metadata", () => {
    it.each(["Policy v3.1", "Master FSD V11", "Policy Version 1.3", "Policy version: 2"])("warns about %s", title => {
        expect(inspectDocumentMetadata(title, "Operative wording.")).toContainEqual(expect.objectContaining({ code: "document-title-version", blocking: false, location: "title" }));
    });
    it.each(["2026-10-11", "11/10/2026", "10.11.26", "October 11, 2026", "11 October 2026", "Oct 2026"])("warns about a title date %s", date => {
        expect(inspectDocumentMetadata(`Policy ${date}`, "Operative wording.")).toContainEqual(expect.objectContaining({ code: "document-title-date", blocking: false }));
    });
    it("flags the reported title and every requested body marker with resulting line numbers", () => {
        const body = ["# Terms", "", "## Version 1.3", "## Changelog", "**History**", "Consolidated from: earlier wording", "## What changed in version 2", "## Notice of changes in version 2", "Changed. Collection rules.", "New. Export rights."].join("\n");
        const result = inspectDocumentMetadata("Master FSD V11, with patches V11.1 and V11.2", body);
        expect(result.map(f => f.code)).toEqual(["document-title-version", "document-title-patches", "document-body-version", ...Array(5).fill("document-body-history"), "document-body-change-marker", "document-body-change-marker"]);
        expect(result.filter(f => f.location === "body").map(f => f.line)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
        expect(result.every(f => f.blocking === false)).toBe(true);
        expect(new Set(result.map(f => f.key)).size).toBe(result.length);
    });
    it("leaves ordinary prose and legal effective-date wording alone", () => {
        expect(inspectDocumentMetadata("Terms of Service", "# Terms of Service\n\nThe Effective Date is the date on the first page.\nHistory helps explain this rule.\nWe support version 3 of the protocol.\nThe new procedure applies today.")).toEqual([]);
        const body = "Version 3.1\nEffective Date: October 11, 2026";
        const findings = inspectDocumentMetadata("Terms v3.1, October 11, 2026", body);
        expect(findings.every(f => !f.blocking && f.message.includes("keep intentional legal versions and effective dates"))).toBe(true);
    });
    it("bounds returned detail while still scanning the complete result", () => {
        const result = inspectDocumentMetadata(undefined, Array(150).fill("New. Synthetic change.").join("\n"));
        expect(result).toHaveLength(100);
        expect(result.at(-1)).toMatchObject({ code: "document-metadata-more", blocking: false, message: expect.stringContaining("51 additional") });
    });
});
