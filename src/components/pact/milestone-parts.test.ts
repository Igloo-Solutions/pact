import { describe, expect, it } from "vitest";
import { inParts, unsentNote } from "./milestone-parts";

describe("inParts", () => {
    it("sends a large selection in parts no bigger than the API takes, and joins the results in order", async () => {
        const calls: number[][] = [];
        const items = Array.from({ length: 250 }, (_, i) => i);
        const sent = await inParts(items, 100, async part => { calls.push(part); return part.map(n => n * 2); });
        expect(calls.map(c => c.length)).toEqual([100, 100, 50]);
        expect(sent).toEqual({ results: items.map(n => n * 2), failure: null, unsent: 0 });
        expect((await inParts([], 100, async () => { throw new Error("not called"); })).results).toEqual([]);
    });
    it("keeps what earlier parts committed when a later part fails, and says how many were not sent", async () => {
        const items = Array.from({ length: 250 }, (_, i) => i);
        const sent = await inParts(items, 100, async part => { if (part[0] === 100) throw new Error("Request failed (503)"); return part; });
        expect(sent.results).toEqual(items.slice(0, 100));
        expect(sent.unsent).toBe(150);
        expect(unsentNote(sent, "tasks")[0]).toBe("150 tasks were not sent: Request failed (503). They stay selected; try again.");
    });
});
