import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { createBoard, type Board, type Task } from "./service";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;

describe.skipIf(!enabled)("task keys, assignee handles and bounded exports", () => {
    let admin: Actor, editor: Actor, board: Board, other: Board, editorHandle: string;
    const run = (name: string, input: unknown, actor = editor) => operations[name](actor, input);
    const make = async (title: string, patch: Record<string, unknown> = {}, on = board) =>
        await run("tasks.create", { boardId: on.id, schemaVersion: on.schema_version, idempotencyKey: id(), patch: { title, ...patch } }) as Task;
    const refusal = async (promise: Promise<unknown>) => { try { await promise; } catch (error) { return error as { code: string; message: string; details: { valid?: string[] } }; } throw new Error("expected a refusal"); };

    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"]) {
            const handle = `${role}-${id().slice(0, 8)}`;
            const row = (await database().query("INSERT INTO public.users(email,role,disabled,handle) VALUES($1,$2,false,$3) RETURNING id", [`${handle}@synthetic.invalid`, role, handle])).rows[0];
            actors.push({ userId: String(row.id), role: role as Actor["role"], scopes: [], sectionScopes: [] });
            if (role === "editor") editorHandle = handle;
        }
        [admin, editor] = actors;
        const key = () => `R${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
        board = await createBoard(admin, { key: key(), name: "Reference board", timezone: "UTC", idempotencyKey: id() });
        other = await createBoard(admin, { key: key(), name: "Other board", timezone: "UTC", idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("reads, updates and comments on a task named by its key", async () => {
        const task = await make("Wire the export filter");
        const read = await run("tasks.get", { boardId: board.id, taskId: task.task_key.toLowerCase() }) as Task;
        expect(read.id).toBe(task.id);
        const updated = await run("tasks.update", { boardId: board.id, taskId: task.task_key, schemaVersion: board.schema_version, expectedVersion: 1, idempotencyKey: id(), patch: { title: "Wire the export key filter" } }) as Task;
        expect(updated).toMatchObject({ id: task.id, version: 2 });
        const comment = await run("tasks.comment", { boardId: board.id, taskId: task.id, taskKey: task.task_key, body: "Both name the same task", idempotencyKey: id() }) as { task_id: string };
        expect(comment.task_id).toBe(task.id);
        const history = await run("tasks.history", { boardId: board.id, taskId: task.task_key, kind: "comments" }) as { data: { body: string }[] };
        expect(history.data.map(c => c.body)).toContain("Both name the same task");
    });

    it("refuses a key and an ID that name different tasks, and a key from another board", async () => {
        const [a, b] = [await make("First neighbouring task"), await make("Second unrelated piece of work")];
        const mismatch = await refusal(run("tasks.comment", { boardId: board.id, taskId: a.id, taskKey: b.task_key, body: "Wrong task", idempotencyKey: id() }));
        expect(mismatch.code).toBe("VALIDATION_ERROR");
        expect(mismatch.message).toContain(a.task_key);
        expect(mismatch.message).toContain(b.task_key);
        const elsewhere = await make("A task on the other board", {}, other);
        expect((await refusal(run("tasks.get", { boardId: board.id, taskId: elsewhere.task_key }))).code).toBe("NOT_FOUND");
        expect((await refusal(run("tasks.get", { boardId: board.id, taskId: `${board.task_prefix}-999999` }))).code).toBe("NOT_FOUND");
    });

    it("lets each tasks.bulk item name its task by key, failing only the item that cannot be found", async () => {
        const task = await make("Bulk target by key");
        const results = await run("tasks.bulk", { items: [
            { boardId: board.id, taskId: task.task_key, schemaVersion: board.schema_version, expectedVersion: 1, idempotencyKey: id(), patch: { priorityId: "high" } },
            { boardId: board.id, taskId: `${board.task_prefix}-999998`, schemaVersion: board.schema_version, expectedVersion: 1, idempotencyKey: id(), patch: { priorityId: "high" } },
        ] }) as { ok: boolean; error?: { code: string } }[];
        expect(results.map(r => r.ok)).toEqual([true, false]);
        expect(results[1].error?.code).toBe("NOT_FOUND");
    });

    it("assigns by handle, stores the member number, and names the handles when one is unknown", async () => {
        const task = await make("Assign this by handle", { assigneeId: `@${editorHandle.toUpperCase()}` });
        expect(task.data.assigneeId).toBe(editor.userId);
        const moved = await run("tasks.update", { boardId: board.id, taskId: task.task_key, schemaVersion: board.schema_version, expectedVersion: 1, idempotencyKey: id(), patch: { assigneeId: editorHandle } }) as Task;
        expect(moved.version).toBe(1);
        const unknown = await refusal(make("Assign to nobody we know", { assigneeId: "no-such-handle" }));
        expect(unknown.code).toBe("VALIDATION_ERROR");
        expect(unknown.message).toContain("@no-such-handle");
        expect(unknown.details.valid).toContain(editorHandle);
    });

    it("exports history for a bounded set of tasks named by key, or changed since a time", async () => {
        const named = [await make("Draft the onboarding checklist"), await make("Measure dashboard latency")];
        const left = await make("Rotate the staging certificate");
        for (const task of [...named, left]) await run("tasks.comment", { boardId: board.id, taskId: task.task_key, body: `Note on ${task.task_key}`, idempotencyKey: id() });
        const exported = await run("tasks.export", { boardId: board.id, format: "json", history: true, query: { filters: [{ field: "key", op: "in", value: named.map(t => t.task_key) }] } }) as { tasks: Task[]; comments: { task_id: string; body: string }[] };
        expect(exported.tasks.map(t => t.id).sort()).toEqual(named.map(t => t.id).sort());
        expect(exported.comments.map(c => c.body).sort()).toEqual(named.map(t => `Note on ${t.task_key}`).sort());
        const since = new Date(Date.now() - 60_000).toISOString();
        const recent = await run("tasks.export", { boardId: board.id, format: "json", query: { filters: [{ field: "updatedAt", op: "after", value: since }] } }) as { tasks: Task[] };
        expect(recent.tasks.map(t => t.id)).toEqual(expect.arrayContaining([...named, left].map(t => t.id)));
        const none = await run("tasks.export", { boardId: board.id, format: "json", query: { filters: [{ field: "updatedAt", op: "after", value: "2999-01-01" }] } }) as { tasks: Task[] };
        expect(none.tasks).toEqual([]);
    });
});
