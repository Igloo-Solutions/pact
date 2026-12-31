import { describe, expect, it } from "vitest";
import { namesDecision, redactTaskContext, storeCurrentWording } from "./visibility";

describe("redactTaskContext", () => {
    it("keeps a board's own custom values, whatever the field is called", () => {
        const task = { data: { title: "T", customValues: { notify: true, decisions: ["a", "b"], decisionKey: "kept" } }, decisions: [{ decisionKey: "PACT-DECI-1", blocking: true, open: true }] };
        const cut = redactTaskContext(task) as typeof task;
        expect(cut.data.customValues).toEqual({ notify: true, decisions: ["a", "b"], decisionKey: "kept" });
        expect(cut.decisions).toEqual([{ unavailable: true, blocking: true, open: true }]);
    });
    it("removes who acted on a decision from events and notices, but not from other activity", () => {
        const events = [
            { operation: "decision.objected", actor: "user:7", data: { decisionKey: "PACT-DECI-1", objection: "No" } },
            { operation: "tasks.update", actor: "user:7", data: { before: {}, after: {} } },
        ];
        const cut = redactTaskContext(events) as { actor: string | null; data: unknown }[];
        expect(cut[0]).toEqual({ operation: "decision.objected", actor: null, data: { decision: "unavailable" } });
        expect(cut[1].actor).toBe("user:7");
        const notice = { id: "n", actorName: "Approver", data: { operation: "decision.objected", title: "Task title", taskKey: "PACT-1", decisionKey: "PACT-DECI-1", actor: "user:7" } };
        expect(redactTaskContext(notice)).toEqual({ id: "n", actorName: null, data: { operation: "decision.objected", title: "Task title", taskKey: "PACT-1", actor: null } });
    });
    it("hides the value of a saved filter on a named decision, and the receipt a pending action came from", () => {
        const view = { definition: { query: { filters: [{ field: "decisions", op: "eq", value: "PACT-DECI-4" }, { field: "decisions", op: "empty" }, { field: "statusId", op: "eq", value: "todo" }] } } };
        expect(redactTaskContext(view)).toEqual({ definition: { query: { filters: [{ field: "decisions", op: "eq", value: "unavailable" }, { field: "decisions", op: "empty" }, { field: "statusId", op: "eq", value: "todo" }] } } });
        expect(redactTaskContext({ id: "a", application_id: "r", state: "pending" })).toEqual({ id: "a", state: "pending" });
    });
    it("finds a named decision filter anywhere in an input, but not in custom values", () => {
        expect(namesDecision({ query: { filters: [{ field: "decisions", op: "in", value: ["X"] }] } })).toBe(true);
        expect(namesDecision({ query: { filters: [{ field: "decisions", op: "empty" }] } })).toBe(false);
        expect(namesDecision({ patch: { customValues: { f: { field: "decisions", op: "eq" } } } })).toBe(false);
    });

    it("drops a stray value on an empty decision filter, and who triggered a decision release", () => {
        expect(redactTaskContext({ field: "decisions", op: "empty", value: "PACT-DECI-9" })).toEqual({ field: "decisions", op: "empty" });
        expect(redactTaskContext({ releasedBy: "p", triggeredBy: "user:7", blockersRemoved: true })).toEqual({ blockersRemoved: true });
        expect(redactTaskContext({ triggeredBy: "user:7", blockersRemoved: true })).toEqual({ triggeredBy: "user:7", blockersRemoved: true });
    });

    it("leaves a task's current text as stored: the upgrade rewrote what the old forms left", () => {
        const task = { task_key: "PACT-9", title: "Decide: which colour", data: { title: "Decide: which colour", description: "Prepare a review brief for the Q3 board meeting." } };
        expect(redactTaskContext(task)).toEqual(task);
    });
});

describe("storeCurrentWording", () => {
    it("stores the exact pair an old form wrote in the generic wording", () => {
        const tracking = { title: "Decide: Refund policy", description: "A change to the wiki is waiting for a decision. Open it: https://x/decisions?id=1 Why: rationale" };
        storeCurrentWording(tracking);
        expect(tracking).toEqual({ title: "Get the linked decision agreed", description: expect.stringContaining("linked to this task") });
        const preparing = { title: "Prepare decision review: Refund policy", description: "Prepare a review brief for DECI-1: Refund policy.\nDecision: https://x/decisions?id=1" };
        storeCurrentWording(preparing);
        expect(preparing.title).toBe("Prepare decision review");
    });
    it("keeps a person's text that only partly looks like a form", () => {
        for (const text of [
            { title: "Q3 board pack", description: "Prepare a review brief for the Q3 board meeting: revenue, hiring, risks." },
            { title: "Countersign", description: "Talked to legal on Monday.\nDecision: https://x/decisions?id=1\nCJ to send the countersigned copy." },
            { title: "Decide: which vendor for Q1 catering", description: "Ordinary notes." },
            { title: "Decide: which vendor" },
            { title: "Prepare decision review: Q3 pack", description: "Prepare a review brief for the Q3 board meeting." },
        ]) { const copy = structuredClone(text); storeCurrentWording(copy); expect(copy).toEqual(text); }
    });
});
