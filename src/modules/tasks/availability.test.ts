import { describe, expect, it } from "vitest";
import { applyOffer, isEligible } from "./availability";
import { defaults, newTask, taskPatch } from "./contracts";
import { queryFromParams, queryToParams } from "../../lib/task-query";

describe("task offers", () => {
    it("matches any caller identity and never an empty offer", () => {
        const refs = new Set(["1", "team:design"]);
        expect(isEligible(refs, ["2", "team:design"])).toBe(true);
        expect(isEligible(refs, ["2"])).toBe(false);
        expect(isEligible(refs, [])).toBe(false);
    });
    it("limits written entries and allows an explicit clear", () => {
        expect(newTask().availableTo).toEqual([]);
        expect(taskPatch.safeParse({ availableTo: Array(51).fill("1") }).success).toBe(false);
        expect(taskPatch.parse({ availableTo: [" @ana "] }).availableTo).toEqual(["@ana"]);
        expect(taskPatch.parse({ availableTo: null }).availableTo).toBeNull();
    });
    it("preserves explicit ownership, unchanged offers and ordinary completion", () => {
        const previous = { ...newTask(), assigneeId: "1", availableTo: ["2"] };
        for (const patch of [{ availableTo: ["3"], assigneeId: "1" }, { availableTo: ["2"] }, { statusId: "done" }]) {
            const data = { ...previous, ...patch };
            applyOffer(defaults, data, patch, previous);
            expect(data.assigneeId).toBe("1");
            expect(data.availableTo).toEqual(patch.availableTo ?? ["2"]);
        }
    });
    it("retains the holder on removal and reopens the same pool for review", () => {
        const previous = { ...newTask(), assigneeId: "1", availableTo: ["2", "3"] };
        for (const patch of [{ availableTo: ["2"] }, { availableTo: previous.availableTo, statusId: "in-review" }]) {
            const data = { ...previous, ...patch };
            applyOffer(defaults, data, patch, previous);
            expect.soft(data.assigneeId).toBe(patch.statusId ? null : "1");
        }
    });
    it("round trips the available view in the URL", () => {
        expect(queryToParams(queryFromParams(new URLSearchParams("view=available"), []), []).view).toBe("available");
    });
});
