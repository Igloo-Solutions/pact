import { describe, expect, it } from "vitest";
import { pocEmbed, splitPocEmbeds } from "./poc-embeds";

const id = "4f9b5937-4464-40fd-a590-dfba336a9622";
describe("POC embeds in wiki markdown", () => {
    it("embeds a pinned POC link that stands alone on a line", () => {
        expect(pocEmbed(`[Acme prototype](/pocs?poc=${id}&version=3)`)).toEqual({ label: "Acme prototype", pocId: id, version: 3, page: undefined });
        expect(pocEmbed(`[Home](https://wiki.example.test/pocs?poc=${id}&version=1&page=pages/home.html)`)).toMatchObject({ version: 1, page: "pages/home.html" });
    });
    it("leaves unpinned, inline and malformed links as ordinary links", () => {
        for (const text of [`[Latest](/pocs?poc=${id})`, `[Zero](/pocs?poc=${id}&version=0)`, `See [the POC](/pocs?poc=${id}&version=3) for detail`, "[Bad](/pocs?poc=nope&version=3)", `[Other](/tasks?poc=${id}&version=3)`]) expect(pocEmbed(text)).toBeUndefined();
    });
    it("splits a document around embeds and ignores code fences", () => {
        const parts = splitPocEmbeds(["# Intake", "", `[Prototype](/pocs?poc=${id}&version=2)`, "", "After.", "```md", `[Example](/pocs?poc=${id}&version=2)`, "```"].join("\n"));
        expect(parts.map(part => "embed" in part ? `embed:${part.embed.version}` : "markdown")).toEqual(["markdown", "embed:2", "markdown"]);
        expect(parts[2]).toMatchObject({ markdown: expect.stringContaining("[Example]") });
        expect(splitPocEmbeds("Plain text")).toEqual([{ markdown: "Plain text" }]);
    });
});
