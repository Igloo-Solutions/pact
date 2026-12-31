import { describe, expect, it } from "vitest";
import { parseMentions } from "./mentions";

describe("comment mentions", () => {
    it("extracts unique lowercase handles at word boundaries", () => {
        expect(parseMentions("@Reviewer-Bot please check; cc @alex and @reviewer-bot again")).toEqual(["reviewer-bot", "alex"]);
    });
    it("ignores email addresses, mid-word signs and invalid handles", () => {
        expect(parseMentions("mail alex@acme.example or support@pact, price@@ -x- @-bad @toolong-handle-that-goes-on-and-on-forever-and-ever")).toEqual([]);
    });
    it("accepts punctuation after a handle and handles at line starts", () => {
        expect(parseMentions("Done.\n@qa-agent, over to you (@ops)!")).toEqual(["qa-agent", "ops"]);
    });
    it("reads a markdown link whose target is the handle its text names", () => {
        expect(parseMentions("[alex](alex) and [@QA-Agent](qa-agent), see [notes](https://example.com) and [alex](other)")).toEqual(["qa-agent", "alex"]);
    });
});
