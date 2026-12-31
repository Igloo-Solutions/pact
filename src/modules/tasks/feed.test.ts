import { describe, expect, it } from "vitest";
import { feedQuery, sseFrame } from "./feed";

describe("board feed contract", () => {
    it("formats resumable server-sent event frames", () => {
        expect(sseFrame("tasks.event", { seq: 7, operation: "tasks.comment" }, 7)).toBe('id: 7\nevent: tasks.event\ndata: {"seq":7,"operation":"tasks.comment"}\n\n');
        expect(sseFrame("ready", { cursor: 0 })).toBe('event: ready\ndata: {"cursor":0}\n\n');
    });
    it("defaults to the start of the board and bounds page size", () => {
        const parsed = feedQuery.parse({ boardId: "3f6c2b1e-6c4a-4c0a-9d1b-2f0e7a5c9b11" });
        expect(parsed).toMatchObject({ after: 0, limit: 100, agentsOnly: false });
        expect(() => feedQuery.parse({ boardId: "3f6c2b1e-6c4a-4c0a-9d1b-2f0e7a5c9b11", limit: 500 })).toThrow();
        expect(() => feedQuery.parse({ boardId: "3f6c2b1e-6c4a-4c0a-9d1b-2f0e7a5c9b11", since: "2026-01-01" })).toThrow();
    });
    it("accepts a newest-first read that pages backwards and narrows by person and task", () => {
        const board = "3f6c2b1e-6c4a-4c0a-9d1b-2f0e7a5c9b11";
        expect(feedQuery.parse({ boardId: board, latest: true, before: 120, people: ["a1"], search: "PACT-7" })).toMatchObject({ latest: true, before: 120, people: ["a1"], search: "PACT-7" });
        // `before` is exclusive like `after`, so a zero upper bound would ask for events before the first one.
        expect(() => feedQuery.parse({ boardId: board, before: 0 })).toThrow();
        expect(() => feedQuery.parse({ boardId: board, people: Array.from({ length: 31 }, (_, i) => `p${i}`) })).toThrow();
    });
});
