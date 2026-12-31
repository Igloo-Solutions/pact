import { describe, expect, it } from "vitest";
import { defaults } from "./contracts";
import { startingOptions } from "./starting-options";

describe("startingOptions", () => {
    it("keeps the usual defaults while they are active", () => {
        expect(startingOptions(defaults)).toEqual({ statusId: "todo", type: "to-do", priorityId: "normal" });
    });
    it("falls back to the first active option, preferring an active then backlog status", () => {
        const retire = <T extends { id: string }>(options: T[], ...ids: string[]) => options.map(o => ids.includes(o.id) ? { ...o, retired: true } : o);
        expect(startingOptions({ statuses: retire(defaults.statuses, "todo"), types: retire(defaults.types, "to-do", "bug"), priorities: retire(defaults.priorities, "normal") }))
            .toEqual({ statusId: "in-progress", type: "feature", priorityId: "low" });
        expect(startingOptions({ ...defaults, statuses: retire(defaults.statuses, "todo", "in-progress") }).statusId).toBe("backlog");
        expect(startingOptions({ ...defaults, statuses: [{ id: "hold", category: "blocked" }, { id: "done", category: "done" }] }).statusId).toBe("hold");
    });
});
