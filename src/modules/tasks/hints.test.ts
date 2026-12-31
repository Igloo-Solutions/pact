import { describe, expect, it } from "vitest";
import { taskHints } from "./hints";

describe("task shape hints", () => {
    it("says nothing about a task with one clear outcome", () => {
        expect(taskHints({ title: "Take the response rate off the public lender page", description: "Privacy 8.2 does not allow it.\n\nDone when the lender page shows no response rate and the browser spec asserts it.", checklist: [{ text: "Remove the figure", done: false }] })).toEqual([]);
    });
    it("points a task that lists many deliverables at subtasks", () => {
        const description = ["**Build changes**", ...Array.from({ length: 8 }, (_, i) => `${i + 1}. PACT-${20 + i}. Change number ${i + 1}.`), "**Questions**", "9. Does the score gate anything today?", "10. Will Regina join?", "11. Who owns the tax engine?"].join("\n");
        const hints = taskHints({ title: "Build changes and open questions", description });
        expect(hints[0]).toMatch(/lists 11 items/);expect(hints[0]).toMatch(/parentId/);
        expect(hints.some(h => /Questions and work share/.test(h))).toBe(true);
    });
    it("counts top-level items, not the detail under them", () => {
        expect(taskHints({ title: "Set up staging isolation", description: "1. Own database\n   - not the production URL\n   - own login\n2. Email to log only\n3. No Twilio credentials" })).toEqual([]);
    });
    it("leaves a parent and a subtask alone", () => {
        const description = Array.from({ length: 6 }, (_, i) => `- item ${i}`).join("\n");
        expect(taskHints({ title: "A broad parent task", description }, true)).toEqual([]);
        expect(taskHints({ title: "A listed subtask here", description, parentId: "00000000-0000-4000-8000-000000000001" })).toEqual([]);
    });
    it("does not mistake one person, a scoped package or a hash name for a crowd", () => {
        expect(taskHints({ title: "Ask about the staging check", description: "@alex please look (@alex), thanks ,@alex. Uses @types/node and @playwright/test. Hash with SHA-256, UTF-8, ISO-8601 and RFC-3339." })).toEqual([]);
        expect(taskHints({ title: "Repro for the login failure", description: ["1. Open login", "2. Enter email", "3. Enter password", "4. Press enter", "5. See the error"].join("\n") })).toEqual([]);
    });
    it("notes several owners, a long checklist and a task too thin to act on", () => {
        expect(taskHints({ title: "Fix the settings group", description: "@alex @zoe and @jamie please look." })[0]).toMatch(/3 people/);
        expect(taskHints({ title: "Release the reminders build", description: "Ship it.", checklist: Array.from({ length: 10 }, () => ({ text: "x", done: false })) })[0]).toMatch(/checklist/);
        expect(taskHints({ title: "Fix login" })[0]).toMatch(/how anyone will know it is done/);
    });
});
