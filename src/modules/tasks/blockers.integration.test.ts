import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { createBoard, createTask, getTask, listTasks, updateTask, type Task } from "./service";
import { listEvents } from "./feed";
import type { LinkedTask } from "./blockers";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;

describe.skipIf(!enabled)("tasks that block other tasks", () => {
    let admin: Actor, editor: Actor, board: Awaited<ReturnType<typeof createBoard>>;
    const make = async (title: string, patch: Record<string, unknown> = {}, blockedBy?: string[]) =>
        createTask(editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title, ...patch }, ...(blockedBy ? { blockedBy } : {}) }) as Promise<Task>;
    const current = async (taskId: string) => (await getTask(editor, { boardId: board.id, taskId })) as { version: number; blockedBy: LinkedTask[]; blocks: LinkedTask[] };
    const block = async (taskId: string, blockedBy: string[], patch: Record<string, unknown> = {}) => {
        const task = await current(taskId);
        return updateTask(editor, { boardId: board.id, taskId, schemaVersion: board.schema_version, expectedVersion: task.version, idempotencyKey: id(), patch, blockedBy }) as Promise<Task>;
    };

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"]) { const row = (await database().query("INSERT INTO public.users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${role}-${id()}@synthetic.invalid`, role])).rows[0]; actors.push({ userId: String(row.id), role: role as Actor["role"], scopes: [], sectionScopes: [] }); }
        [admin, editor] = actors;
        board = await createBoard(admin, { key: `B${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Blocker board", timezone: "UTC", idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("sets, replaces and clears what a task waits on, with a version and an event for each move", async () => {
        const api = await make("Ship the API");
        const schema = await make("Agree the schema");
        const ui = await make("Build the screen", {}, [api.task_key, schema.id]);
        let read = await current(ui.id);
        expect(read.blockedBy.map(b => b.key)).toEqual([api.task_key, schema.task_key]);
        expect(read.blockedBy[0]).toMatchObject({ id: api.id, title: "Ship the API", statusId: "todo", priorityId: "normal", closed: false, archived: false });
        expect((await current(api.id)).blocks.map(b => b.id)).toEqual([ui.id]);

        const replaced = await block(ui.id, [schema.task_key]);
        expect(replaced.version).toBe(read.version + 1);
        read = await current(ui.id);
        expect(read.blockedBy.map(b => b.id)).toEqual([schema.id]);
        expect((await current(api.id)).blocks).toEqual([]);

        // Omitting blockedBy leaves the set alone; resending the same set is not a change.
        const renamed = await updateTask(editor, { boardId: board.id, taskId: ui.id, schemaVersion: board.schema_version, expectedVersion: read.version, idempotencyKey: id(), patch: { title: "Build the screen now" } }) as Task;
        expect((await current(ui.id)).blockedBy.map(b => b.id)).toEqual([schema.id]);
        const same = await block(ui.id, [schema.id]);
        expect(same.version).toBe(renamed.version);

        const cleared = await block(ui.id, []);
        expect(cleared.version).toBe(renamed.version + 1);
        expect((await current(ui.id)).blockedBy).toEqual([]);

        const feed = await listEvents(editor, { boardId: board.id, taskId: ui.id });
        const moves = feed.data.map(e => (e.data as { blockedBy?: { before: { key: string }[]; after: { key: string }[] } }).blockedBy).filter(Boolean);
        expect(moves.map(m => [m!.before.map(b => b.key), m!.after.map(b => b.key)])).toEqual([
            [[], [api.task_key, schema.task_key]],
            [[api.task_key, schema.task_key], [schema.task_key]],
            [[schema.task_key], []],
        ]);
    });

    it("refuses self links, other boards, archived blockers, unknown tasks and cycles, and leaves the set unchanged", async () => {
        const a = await make("A"), b = await make("B"), c = await make("C");
        await expect(block(a.id, [a.task_key])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/cannot be blocked by itself/) });
        const other = await createBoard(admin, { key: `O${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Other board", timezone: "UTC", idempotencyKey: id() });
        const elsewhere = await createTask(editor, { boardId: other.id, schemaVersion: other.schema_version, idempotencyKey: id(), patch: { title: "Elsewhere" } }) as Task;
        await expect(block(a.id, [elsewhere.task_key])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/on another board/) });
        await expect(block(a.id, ["NOPE-999999"])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/No task matches NOPE-999999/) });
        const archived = await make("Archived");
        await updateTask(editor, { boardId: board.id, taskId: archived.id, schemaVersion: board.schema_version, expectedVersion: archived.version, idempotencyKey: id(), patch: {}, archived: true });
        await expect(block(a.id, [archived.id])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/archived/) });

        // A waits on B, B waits on C: C cannot wait on A, directly or through the chain.
        await block(a.id, [b.id]);
        await block(b.id, [c.id]);
        await expect(block(c.id, [a.id])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/would be a cycle/) });
        await expect(block(b.id, [c.id, a.id])).rejects.toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringMatching(/cycle/) });
        await expect(make("D", {}, [a.task_key, a.task_key])).resolves.toBeTruthy();
        expect((await current(c.id)).blockedBy).toEqual([]);
        expect((await current(b.id)).blockedBy.map(x => x.id)).toEqual([c.id]);
    });

    it("reports what each listed task holds up, counting only open work, and filters and sorts by it", async () => {
        const fresh = await createBoard(admin, { key: `L${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Ranking board", timezone: "UTC", idempotencyKey: id() });
        const on = (title: string, patch: Record<string, unknown> = {}, blockedBy?: string[]) => createTask(editor, { boardId: fresh.id, schemaVersion: fresh.schema_version, idempotencyKey: id(), patch: { title, ...patch }, ...(blockedBy ? { blockedBy } : {}) }) as Promise<Task>;
        const rows = async (query: Record<string, unknown>) => (await listTasks(editor, { boardId: fresh.id, query: { limit: 200, ...query } })).data as Task[];
        const root = await on("Root blocker", { priorityId: "low" });
        const side = await on("Side blocker", { priorityId: "low" });
        const free = await on("Blocks nothing");
        await on("Urgent follower", { priorityId: "urgent" }, [side.id]);
        await on("Normal follower", { priorityId: "normal" }, [root.id]);
        await on("High follower", { priorityId: "high" }, [root.id]);
        await on("Finished follower", { priorityId: "urgent", statusId: "done" }, [root.id]);

        const all = await rows({});
        const byTitle = (title: string) => all.find(t => t.data.title === title)!;
        // The done follower is not counted, so root holds two open tasks and its highest is High, not Urgent.
        expect(byTitle("Root blocker").blocking).toEqual({ open: 2, highestPriorityId: "high" });
        expect(byTitle("Side blocker").blocking).toEqual({ open: 1, highestPriorityId: "urgent" });
        expect(byTitle("Blocks nothing").blocking).toEqual({ open: 0, highestPriorityId: null });
        expect(byTitle("High follower").blockedBy).toEqual([{ id: root.id, key: root.task_key, open: true }]);

        const titles = (tasks: Task[]) => tasks.map(t => t.data.title);
        expect(titles(await rows({ sorts: [{ field: "blocks", direction: "desc" }] })).slice(0, 2)).toEqual(["Root blocker", "Side blocker"]);
        expect(titles(await rows({ sorts: [{ field: "blocksPriority", direction: "desc" }] })).slice(0, 2)).toEqual(["Side blocker", "Root blocker"]);
        expect(titles(await rows({ sorts: [{ field: "blocksPriority", direction: "asc" }] })).slice(0, 2)).toEqual(["Root blocker", "Side blocker"]);
        expect(titles(await rows({ filters: [{ field: "blocks", op: "empty", value: false }], sorts: [{ field: "key", direction: "asc" }] }))).toEqual(["Root blocker", "Side blocker"]);
        expect(titles(await rows({ filters: [{ field: "blocks", op: "empty" }] }))).not.toContain("Root blocker");
        expect(titles(await rows({ filters: [{ field: "blockedBy", op: "in", value: [root.task_key.toLowerCase()] }], sorts: [{ field: "key", direction: "asc" }] }))).toEqual(["Normal follower", "High follower", "Finished follower"]);
        expect(titles(await rows({ filters: [{ field: "blockedBy", op: "empty" }], sorts: [{ field: "key", direction: "asc" }] }))).toEqual(["Root blocker", "Side blocker", "Blocks nothing"]);
        expect(titles(await rows({ filters: [{ field: "blockedBy", op: "empty", value: false }], sorts: [{ field: "key", direction: "asc" }] }))).toEqual(["Urgent follower", "Normal follower", "High follower", "Finished follower"]);

        // Closing the blocker frees its followers for blockedBy empty, and paging keeps the ranked order whole.
        const sideNow = await getTask(editor, { boardId: fresh.id, taskId: side.id });
        await updateTask(editor, { boardId: fresh.id, taskId: side.id, schemaVersion: fresh.schema_version, expectedVersion: sideNow.version, idempotencyKey: id(), patch: { statusId: "done" } });
        expect(titles(await rows({ filters: [{ field: "blockedBy", op: "empty" }] }))).toContain("Urgent follower");
        // A closed blocker holds nothing up any more: it reports zero and leaves the blocks filter.
        expect((await rows({})).find(t => t.id === side.id)!.blocking).toEqual({ open: 0, highestPriorityId: null });
        expect(titles(await rows({ filters: [{ field: "blocks", op: "empty", value: false }] }))).toEqual(["Root blocker"]);
        const seen: string[] = [];
        let cursor: string | undefined;
        do { const page = await listTasks(editor, { boardId: fresh.id, query: { limit: 2, cursor, sorts: [{ field: "blocks", direction: "desc" }] } }); seen.push(...page.data.map(t => t.id)); cursor = page.nextCursor ?? undefined; } while (cursor);
        expect(seen[0]).toBe(root.id);
        expect(new Set(seen).size).toBe(7);
        expect(seen).toContain(free.id);
        // The board pages nested, where the sort runs over top-level rows and their context parents.
        const nested = await listTasks(editor, { boardId: fresh.id, nested: true, query: { limit: 50, sorts: [{ field: "blocksPriority", direction: "desc" }, { field: "blocks", direction: "desc" }] } });
        expect(nested.data[0].id).toBe(root.id);

        await expect(rows({ group: "blocks" })).rejects.toThrow();
        await expect(rows({ filters: [{ field: "blocksPriority", op: "empty" }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await expect(rows({ filters: [{ field: "blocks", op: "in", value: ["x"] }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });
});
