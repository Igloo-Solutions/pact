import { describe, expect, it } from "vitest";
import { defaults, query } from "./contracts";
import { taskQuerySQL } from "./query-sql";
import { selectTasks, type Board, type Task } from "./service";

const board = { id: "00000000-0000-4000-8000-000000000001", key: "T", name: "Test", timezone: "UTC", schema_version: 1, definition: defaults, archived: false } as unknown as Board;
const task = (id: string, updated: string) => ({ id, task_key: `T-${id}`, board_id: board.id, version: 1, archived: false, created_at: "2026-01-01T00:00:00Z", updated_at: updated, data: { title: id, statusId: "todo" } }) as unknown as Task;

describe("task query timestamps", () => {
    it("sorts by the row timestamps", () => {
        const args = query.parse({ sorts: [{ field: "updatedAt", direction: "desc" }, { field: "createdAt", direction: "asc" }] });
        expect(taskQuerySQL(board, args, "1").order).toBe("t.updated_at DESC,t.created_at ASC,t.task_number ASC");
        const sorted = selectTasks([task("a", "2026-01-02T00:00:00Z"), task("b", "2026-01-03T00:00:00Z")], board, args, "1");
        expect(sorted.map(t => t.id)).toEqual(["b", "a"]);
    });
    it("filters by the row timestamps, but never groups by them", () => {
        const sql = taskQuerySQL(board, query.parse({ filters: [{ field: "updatedAt", op: "after", value: "2026-01-02" }, { field: "createdAt", op: "before", value: "2026-01-05T12:00:00+02:00" }] }), "1");
        expect(sql.where).toContain("t.updated_at > $3::timestamptz");
        expect(sql.where).toContain("t.created_at < $4::timestamptz");
        expect(sql.params.slice(2)).toEqual(["2026-01-02T00:00:00.000Z", "2026-01-05T10:00:00.000Z"]);
        const args = query.parse({ filters: [{ field: "updatedAt", op: "after", value: "2026-01-02" }] });
        expect(selectTasks([task("a", "2026-01-01T09:00:00Z"), task("b", "2026-01-03T00:00:00Z")], board, args, "1").map(t => t.id)).toEqual(["b"]);
        expect(() => taskQuerySQL(board, query.parse({ filters: [{ field: "updatedAt", op: "eq", value: "2026-01-01" }] }), "1")).toThrow(/updatedAt filters support before and after/);
        expect(() => taskQuerySQL(board, query.parse({ filters: [{ field: "updatedAt", op: "after", value: "last week" }] }), "1")).toThrow(/Timestamp filters take a date/);
        expect(() => taskQuerySQL(board, query.parse({ group: "createdAt" }), "1")).toThrow(/cannot group/);
    });
    it("filters by task key or ID, up to 200 at once", () => {
        const sql = taskQuerySQL(board, query.parse({ filters: [{ field: "key", op: "in", value: ["t-1", "T-2"] }] }), "1");
        expect(sql.where).toContain("upper(t.task_key)=ANY($3::text[]) OR t.id::text=ANY($4::text[])");
        expect(sql.params[2]).toEqual(["T-1", "T-2"]);
        const tasks = [task("a", "2026-01-02T00:00:00Z"), task("b", "2026-01-02T00:00:00Z"), task("c", "2026-01-02T00:00:00Z")];
        expect(selectTasks(tasks, board, query.parse({ filters: [{ field: "key", op: "in", value: ["t-a", "c"] }] }), "1").map(t => t.id)).toEqual(["a", "c"]);
        expect(selectTasks(tasks, board, query.parse({ filters: [{ field: "key", op: "eq", value: "T-b" }] }), "1").map(t => t.id)).toEqual(["b"]);
        expect(() => taskQuerySQL(board, query.parse({ filters: [{ field: "key", op: "in", value: Array.from({ length: 201 }, (_, i) => `T-${i}`) }] }), "1")).toThrow(/at most 200/);
        expect(() => taskQuerySQL(board, query.parse({ filters: [{ field: "key", op: "contains", value: "T" }] }), "1")).toThrow(/key filters support eq and in/);
    });
    it("sorts by task number, and people by name", () => {
        expect(taskQuerySQL(board, query.parse({ sorts: [{ field: "key", direction: "desc" }] }), "1").order).toBe("t.task_number DESC");
        expect(taskQuerySQL(board, query.parse({ sorts: [{ field: "assigneeId", direction: "asc" }] }), "1").order).toMatch(/^lower\(COALESCE\(\s*\(SELECT COALESCE\(NULLIF\(u\.display_name/);
        const numbered = [task("a", "2026-01-02T00:00:00Z"), task("b", "2026-01-02T00:00:00Z")];numbered[0].task_key = "T-10";numbered[1].task_key = "T-9";
        expect(selectTasks(numbered, board, query.parse({ sorts: [{ field: "key", direction: "asc" }] }), "1").map(t => t.id)).toEqual(["b", "a"]);
    });
    it("still reports an unknown field as a schema conflict", () => {
        expect(() => taskQuerySQL(board, query.parse({ sorts: [{ field: "modified", direction: "asc" }] }), "1")).toThrow(/Repair view field/);
    });
    it("filters, sorts and groups by the actor that created a task", () => {
        const args = query.parse({ filters: [{ field: "createdBy", op: "in", value: ["agent:a1"] }], sorts: [{ field: "createdBy", direction: "asc" }], group: "createdBy" });
        expect(() => taskQuerySQL(board, args, "1")).not.toThrow();
        const mine = { ...task("a", "2026-01-02T00:00:00Z") }, theirs = { ...task("b", "2026-01-02T00:00:00Z") };
        mine.data = { ...mine.data, createdBy: "agent:a1" }; theirs.data = { ...theirs.data, createdBy: "user:2" };
        expect(selectTasks([mine, theirs], board, args, "1").map(t => t.id)).toEqual(["a"]);
    });
});
