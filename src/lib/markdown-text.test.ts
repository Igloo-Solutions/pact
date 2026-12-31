import { describe, expect, it } from "vitest";
import { excerptFromMarkdown, plainFromMarkdown, withoutOwnTitle } from "./markdown-text";

describe("plainFromMarkdown", () => {
    it("removes callout, emphasis and heading syntax", () => {
        expect(plainFromMarkdown("> **For Jay.** How to put something into the wiki.\n\n## State\n\nDone."))
            .toBe("For Jay. How to put something into the wiki. State Done.");
    });
    it("turns tables into readable separators without pipe soup", () => {
        const table = "| Field | Value |\n|---|---|\n| Version | 2.2 |\n| Written | 2026-08 |";
        expect(plainFromMarkdown(table)).toBe("Field · Value Version · 2.2 Written · 2026-08");
    });
    it("keeps link text, drops images, code fences and HTML", () => {
        expect(plainFromMarkdown("See [the guide](/docs/pages/guide) ![img](a.png) <br>`code`\n```js\nignored()\n```\nend"))
            .toBe("See the guide code end");
    });
    it("strips list markers and horizontal rules", () => {
        expect(plainFromMarkdown("- one\n2. two\n---\n* three")).toBe("one two three");
    });
    it("returns an empty string for missing input", () => {
        expect(plainFromMarkdown(null)).toBe("");
        expect(plainFromMarkdown(undefined)).toBe("");
    });
});

describe("excerptFromMarkdown", () => {
    it("clips at a word boundary with an ellipsis", () => {
        expect(excerptFromMarkdown("alpha beta gamma delta", 12)).toBe("alpha beta…");
    });
    it("returns short text unchanged", () => {
        expect(excerptFromMarkdown("**short**", 50)).toBe("short");
    });
    it("drops the title a document repeats in its first line", () => {
        expect(excerptFromMarkdown("# Deployment and instances\n\nOne Docker image, one process.", 80, "Deployment and instances")).toBe("One Docker image, one process.");
    });
    it("keeps the text when it does not begin with the title", () => {
        expect(excerptFromMarkdown("One Docker image.", 80, "Deployment")).toBe("One Docker image.");
    });
    it("leaves section headings out, and keeps them when there is nothing else", () => {
        expect(excerptFromMarkdown("Rules we use.\n\n## Say it plainly\n\nUse known words.", 80)).toBe("Rules we use. Use known words.");
        expect(excerptFromMarkdown("## Only a heading", 80)).toBe("Only a heading");
    });
});

describe("withoutOwnTitle", () => {
    it("drops a first heading that repeats the title, and nothing else", () => {
        expect(withoutOwnTitle("# Release *process*\n\nSteps.", "Release process")).toBe("Steps.");
        expect(withoutOwnTitle("# Another title\n\nSteps.", "Release process")).toBe("# Another title\n\nSteps.");
        expect(withoutOwnTitle("Steps.\n\n# Release process", "Release process")).toBe("Steps.\n\n# Release process");
    });
});
