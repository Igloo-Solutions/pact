import { describe, expect, it } from "vitest";
import { optionSwatches, paletteSwatch, prioritySwatch, statusSwatch } from "./board-colors";

describe("board colors", () => {
    it("gives status categories fixed meanings and unknown ones the backlog tone", () => {
        expect(statusSwatch("done").bg).toBe("#047857");
        expect(statusSwatch("blocked").bg).toBe("#dc2626");
        expect(statusSwatch(undefined)).toEqual(statusSwatch("backlog"));
    });
    it("keeps priority colors stable and falls back to the palette for custom ids", () => {
        expect(prioritySwatch("urgent").bg).toBe("#dc2626");expect(prioritySwatch("normal").bg).toBe("#eab308");
        expect(prioritySwatch("someday", 1)).toEqual(prioritySwatch("someday", 1));
    });
    it("hashes seeds to the same swatch every time", () => {
        expect(paletteSwatch("42")).toEqual(paletteSwatch("42"));
        expect(paletteSwatch("42").bg).toMatch(/^#/);
    });
    it("maps option lists by kind", () => {
        const swatches = optionSwatches("status", [{ id: "todo", category: "active" }, { id: "done", category: "done" }]);
        expect(swatches.todo.bg).toBe("#0369a1");expect(optionSwatches("status",[{id:"custom",category:"active"}]).custom.bg).toBe("#2563eb");
        expect(Object.keys(optionSwatches("other", [{ id: "a" }, { id: "b" }]))).toEqual(["a", "b"]);
    });
});
