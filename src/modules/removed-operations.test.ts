import { describe, expect, it } from "vitest";
import { operations } from "./operations";
import { removedOperations, removalOf, removalMessage } from "./removed-operations";

describe("withdrawn operations", () => {
    it("names a replacement that exists, and never shadows a live operation", () => {
        for (const [name, removal] of Object.entries(removedOperations)) {
            expect(Object.hasOwn(operations, name), `${name} is still implemented`).toBe(false);
            expect(removal.removedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            // The replacement names at least one operation a caller can actually send today.
            const named = removal.replacement.match(/\b(context|tasks|boards|pocs|code|repositories)\.[a-z_]+/g) ?? [];
            expect(named.length, `${name} names no replacement operation`).toBeGreaterThan(0);
            for (const candidate of named) expect(Object.hasOwn(operations, candidate), `${candidate} does not exist`).toBe(true);
        }
    });
    it("tells a caller it was withdrawn rather than unknown", () => {
        const removal = removalOf("wiki.get")!;
        expect(removal).toBeTruthy();
        expect(removalMessage("wiki.get", removal)).toContain("was removed on 2026-09-19");
        expect(removalMessage("wiki.get", removal)).toContain("context.read");
        expect(removalOf("wiki.nonsense")).toBeUndefined();
        expect(removalOf("constructor")).toBeUndefined();
    });
});
