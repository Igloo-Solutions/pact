import { describe, expect, it } from "vitest";
import { acknowledged, findDuplicates, titleScore, unexplained, words, type Candidate } from "./duplicates";

const open = (key: string, title: string, description = ""): Candidate => ({ id: `id-${key}`, key, title, description, statusId: "todo" });

describe("duplicate check on new tasks", () => {
    it("scores the share of the new title's words found in the other title, ignoring filler words and case", () => {
        expect(words("Fix the login page on Safari")).toEqual(["fix", "login", "page", "safari"]);
        expect(titleScore("Fix the login page", "Login page: fix redirect loop")).toBe(1);
        expect(titleScore("Board guide for agents", "Agents: board guide at session start")).toBe(1);
        expect(titleScore("Export tasks to CSV", "Import tasks from Monday")).toBeCloseTo(1 / 3);
        expect(titleScore("the of and", "anything")).toBe(0);
    });

    it("holds a close title match and only warns about overlapping wording", () => {
        const result = findDuplicates({ title: "Board guide: give agents each board's rules", description: "Admins write a guide per board." }, [
            open("PACT-40", "Board guide: give an agent each board's working rules at session start"),
            open("PACT-12", "Agent onboarding", "Admins write a guide for each board so agents learn the board's working rules."),
            open("PACT-3", "Rotate the session secret", "Ops work with nothing in common."),
        ]);
        expect(result.held.map(m => m.key)).toEqual(["PACT-40"]);
        expect(result.held[0]).toMatchObject({ match: "title", id: "id-PACT-40" });
        expect(result.similar.map(m => m.key)).toEqual(["PACT-12"]);
        expect(result.similar[0].score).toBeGreaterThanOrEqual(0.35);
    });

    it("reports at most five body warnings, most similar first", () => {
        const candidates = Array.from({ length: 8 }, (_, i) => open(`T-${i + 1}`, `Unrelated ${i}`, `invoice pdf export totals rounding ${"x".repeat(i)}`));
        const result = findDuplicates({ title: "Invoice totals", description: "pdf export rounding" }, candidates);
        expect(result.held).toEqual([]);
        expect(result.similar).toHaveLength(5);
        expect(result.similar.map(m => m.score)).toEqual([...result.similar.map(m => m.score)].sort((a, b) => b - a));
    });

    it("needs a reason for every held match, named by key in any case or by ID", () => {
        const held = findDuplicates({ title: "Login page fix" }, [open("PACT-1", "Fix login page"), open("PACT-2", "Login page fix for Safari")]).held;
        expect(held.map(m => m.key)).toEqual(["PACT-1", "PACT-2"]);
        expect(unexplained(held, undefined).map(m => m.key)).toEqual(["PACT-1", "PACT-2"]);
        expect(unexplained(held, { "pact-1": "Different browser" }).map(m => m.key)).toEqual(["PACT-2"]);
        expect(unexplained(held, { "pact-1": "a", "id-PACT-2": "b" })).toEqual([]);
        expect(acknowledged(held, { "pact-1": "a", "id-PACT-2": "b" })).toEqual([{ key: "PACT-1", id: "id-PACT-1", reason: "a" }, { key: "PACT-2", id: "id-PACT-2", reason: "b" }]);
    });
});
