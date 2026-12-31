import { describe, expect, it } from "vitest";
import type { Task } from "@/modules/tasks/service";
import { mergeTaskPages, myWorkHref, refreshTaskPages, type TaskPage } from "./task-query";

const row = (id: string, context = false) => ({ id, context } as Task);
const page = (data: Task[], nestedSubtasks: Task[], nextCursor: string | null = null): TaskPage =>
    ({ data, nestedSubtasks, nextCursor, total: 2, matchTotal: 2 });

describe("My open work", () => {
    it("prefers real matches across pages, counts children once and flags truncated offers", () => {
        const preview = page([row("a"),row("b", true),row("c", true)], [row("z"),row("z")], "more");
        const first = page([row("a",true)], [row("x")], "next");
        const result = mergeTaskPages([first, page([row("b")], [])], preview);
        expect(result.data).toEqual([row("a"),row("b"),row("c",true)]);
        expect(result.nestedSubtasks).toEqual([row("x"),row("z")]);
        expect(result.matchTotal).toBe(4);
        expect(result.offered).toEqual(["a","c"]);
        expect(result.truncated).toBe(true);
        expect(result.offerTotal).toBe(preview.matchTotal);
    });
    it("reports offered subtasks under a parent the reader already owns, so the parent can open on its own", () => {
        // The parent is assigned to the reader; only its child is on offer, so the offer page returns the parent as context.
        const mine = page([row("p")], [row("own-kid")]);
        const offers = page([row("p", true)], [row("offered-kid")]);
        const result = mergeTaskPages([mine], offers);
        expect(result.offered).toEqual([]);
        expect(result.offeredSubtasks).toEqual(["offered-kid"]);
        expect(result.nestedSubtasks.map(t => t.id)).toEqual(["own-kid", "offered-kid"]);
    });
    it("refreshes exactly the loaded pages with fresh cursors", async () => {
        const first = page([], [], "fresh"), second = page([], [], "next");
        expect(await refreshTaskPages(first, 2, async cursor => {
            expect(cursor).toBe("fresh");
            return second;
        })).toEqual([first, second]);
    });
    it("links to the board only once it has loaded", () => {
        expect(myWorkHref()).toBe("/tasks");
        expect(myWorkHref("board","task")).toBe("/tasks?boardId=board&view=my-open&taskId=task");
    });
});
